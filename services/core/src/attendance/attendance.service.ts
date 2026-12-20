import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { ProblemException, translatePgError } from '../common/problem';
import { fromDbBigint, formatRupees, type Paise } from '../common/money';
import type { AttendanceMarkDto, BulkSyncDto, WorkerConfirmationDto } from './attendance.dto';

export interface AttendanceResult {
  id: string;
  workerId: string;
  siteId: string;
  workDate: string;
  status: string;
  anomalyFlags: string[];
  accruedPaise: Paise;
  accruedDisplay: string;
  ledgerGroupId: string | null;
}

export type SyncOutcome = 'ACCEPTED' | 'DUPLICATE' | 'REJECTED';

export interface SyncItemResult {
  clientRef: string | null;
  deploymentId: string;
  workDate: string;
  outcome: SyncOutcome;
  eventId: string | null;
  anomalyFlags: string[];
  errorCode: string | null;
  errorDetail: string | null;
}

export interface BulkSyncResult {
  accepted: number;
  duplicates: number;
  rejected: number;
  flagged: number;
  results: SyncItemResult[];
}

@Injectable()
export class AttendanceService {
  private readonly log = new Logger(AttendanceService.name);

  constructor(private readonly db: DbService) {}

  /** Mark one worker's attendance and accrue the day's wage. */
  async mark(dto: AttendanceMarkDto, actorId: string): Promise<AttendanceResult> {
    return this.db.transaction(async (client) => this.insertAndAccrue(client, dto, actorId));
  }

  /**
   * Sync a batch captured offline.
   *
   * Each event is written in its OWN transaction. A single bad event — a stale
   * deployment id, a duplicate from a partial earlier sync — must never reject
   * the other 499. The supervisor gets per-item outcomes and the app clears
   * only what was accepted.
   *
   * This is the difference between a supervisor who keeps using the app and one
   * who gives up in week two.
   */
  async bulkSync(
    dto: BulkSyncDto,
    actorId: string,
    /** Deployments this caller may write to. Computed once by the controller. */
    allowedDeployments: Set<string>,
  ): Promise<BulkSyncResult> {
    const results: SyncItemResult[] = [];
    let accepted = 0;
    let duplicates = 0;
    let rejected = 0;
    let flagged = 0;

    // ONE transaction for the whole batch, with a savepoint per item.
    //
    // This used to open a transaction per mark. Every ledger insert takes a
    // single global advisory lock — the hash chain needs a total order, so
    // there is exactly one — and a forty-five mark batch therefore acquired
    // and released that lock forty-five times, sequentially, with a round trip
    // each way. Measured at 32 ms per mark, and adding concurrency bought
    // nothing at all because every writer queued on the same lock.
    //
    // The savepoint is what makes one transaction safe here: an item that
    // fails rolls back to its own savepoint and the rest of the batch
    // continues, which is the property the per-item outcomes depend on. A
    // partial failure must never reject the whole batch.
    await this.db.transaction(async (client) => {
      for (const event of dto.events) {
        // Outside the caller's chain: reject this item, keep the rest.
        if (!allowedDeployments.has(event.deploymentId)) {
          rejected += 1;
          results.push({
            clientRef: event.clientRef ?? null,
            deploymentId: event.deploymentId,
            workDate: event.workDate,
            outcome: 'REJECTED',
            eventId: null,
            anomalyFlags: [],
            errorCode: 'FORBIDDEN',
            errorDetail: 'This deployment is outside your organisation.',
          });
          continue;
        }

        await client.query('SAVEPOINT item');
        try {
          const res = await this.insertAndAccrue(
            client,
            { ...event, deviceId: event.deviceId || dto.deviceId },
            actorId,
          );
          await client.query('RELEASE SAVEPOINT item');
          accepted += 1;
          if (res.anomalyFlags.length > 0) flagged += 1;
          results.push({
            clientRef: event.clientRef ?? null,
            deploymentId: event.deploymentId,
            workDate: event.workDate,
            outcome: 'ACCEPTED',
            eventId: res.id,
            anomalyFlags: res.anomalyFlags,
            errorCode: null,
            errorDetail: null,
          });
        } catch (err) {
          // Undo just this item. Without the rollback the transaction is
          // aborted and every remaining mark in the batch fails with it.
          await client.query('ROLLBACK TO SAVEPOINT item');
          const problem = err instanceof ProblemException ? err : translatePgError(err);
          const code = problem?.errorCode ?? 'INTERNAL_ERROR';
          const isDuplicate = code === 'ATTENDANCE_ALREADY_MARKED';

          if (isDuplicate) duplicates += 1;
          else rejected += 1;

          results.push({
            clientRef: event.clientRef ?? null,
            deploymentId: event.deploymentId,
            workDate: event.workDate,
            outcome: isDuplicate ? 'DUPLICATE' : 'REJECTED',
            eventId: null,
            anomalyFlags: [],
            errorCode: code,
            errorDetail: problem?.detail ?? 'Could not record this mark.',
          });
        }
      }
    });

    return { accepted, duplicates, rejected, flagged, results };
  }

  /**
   * Insert the attendance row, then accrue wages via the database function so
   * the ledger posting stays in one place. Anomaly flagging happens in a
   * trigger, so the flags come back on the returned row.
   */
  private async insertAndAccrue(
    client: PoolClient,
    dto: AttendanceMarkDto,
    actorId: string,
  ): Promise<AttendanceResult> {
    const dep = await client.query<{
      worker_id: string;
      site_id: string;
      status: string;
    }>(
      `SELECT worker_id, site_id, status FROM deployment WHERE id = $1`,
      [dto.deploymentId],
    );
    if (dep.rowCount === 0) {
      throw ProblemException.notFound('Deployment', dto.deploymentId);
    }
    const deployment = dep.rows[0]!;
    if (deployment.status !== 'ACTIVE') {
      throw ProblemException.unprocessable(
        'VALIDATION_FAILED',
        'Deployment is not active',
        `Deployment ${dto.deploymentId} has status ${deployment.status}.`,
      );
    }

    // Partitions are provisioned twelve months ahead, but an offline device
    // could sync a date outside the window. Create it on demand rather than
    // failing a legitimate record.
    await client.query(`SELECT ensure_attendance_partition($1::date)`, [dto.workDate]);

    const inserted = await client.query<{
      id: string;
      anomaly_flags: string[];
    }>(
      `INSERT INTO attendance_event (
         deployment_id, worker_id, site_id, work_date, status,
         hours_worked, overtime_hours, absence_reason,
         marked_by, source, device_id, captured_at,
         geo_lon, geo_lat, geo_accuracy_m, liveness_ref, liveness_score)
       VALUES ($1, $2, $3, $4::date, $5,
               $6, $7, $8,
               $9, 'SUPERVISOR_APP', $10, $11::timestamptz,
               $12, $13, $14, $15, $16)
       -- Cast to text[]: node-postgres has no parser for an array of a custom
       -- enum type and would hand back the raw literal '{...}' as a string.
       RETURNING id, anomaly_flags::text[] AS anomaly_flags`,
      [
        dto.deploymentId,
        deployment.worker_id,
        deployment.site_id,
        dto.workDate,
        dto.status,
        dto.hoursWorked,
        dto.overtimeHours,
        dto.absenceReason ?? null,
        actorId,
        dto.deviceId,
        dto.capturedAt,
        dto.geo?.lon ?? null,
        dto.geo?.lat ?? null,
        dto.geo?.accuracyM ?? null,
        dto.livenessRef ?? null,
        dto.livenessScore ?? null,
      ],
    );

    const event = inserted.rows[0]!;

    // Accrue. Returns null for ABSENT/LEAVE/HOLIDAY — nothing is owed.
    const accrual = await client.query<{ group_id: string | null }>(
      `SELECT accrue_wage_for_attendance($1, $2::date) AS group_id`,
      [event.id, dto.workDate],
    );
    const ledgerGroupId = accrual.rows[0]?.group_id ?? null;

    let accrued: Paise = fromDbBigint(0);
    if (ledgerGroupId) {
      const amt = await client.query<{ amount_paise: string }>(
        `SELECT amount_paise FROM ledger_entry
          WHERE entry_group_id = $1 AND account_type = 'WORKER_WAGE_PAYABLE'
          LIMIT 1`,
        [ledgerGroupId],
      );
      accrued = fromDbBigint(amt.rows[0]?.amount_paise);
    }

    return {
      id: event.id,
      workerId: deployment.worker_id,
      siteId: deployment.site_id,
      workDate: dto.workDate,
      status: dto.status,
      anomalyFlags: event.anomaly_flags ?? [],
      accruedPaise: accrued,
      accruedDisplay: formatRupees(accrued),
      ledgerGroupId,
    };
  }

  /**
   * Worker confirms or disputes their own record, from the end-of-day
   * WhatsApp/IVR prompt. A denial is the strongest fraud signal available and
   * is recorded as such.
   */
  async recordWorkerConfirmation(
    eventId: string,
    workDate: string,
    dto: WorkerConfirmationDto,
  ): Promise<{ confirmed: boolean; flagged: boolean }> {
    const updated = await this.db.query<{ worker_id: string }>(
      `UPDATE attendance_event
          SET worker_confirmed = $3,
              worker_confirmed_at = now()
        WHERE id = $1 AND work_date = $2::date
        RETURNING worker_id`,
      [eventId, workDate, dto.confirmed],
    );
    if (updated.length === 0) {
      throw ProblemException.notFound('Attendance event', eventId);
    }

    await this.db.query(
      `INSERT INTO audit_log
         (action, subject_type, subject_id, worker_id, detail)
       VALUES ('WRITE', 'attendance', $1::text, $2::uuid, $3::jsonb)`,
      [
        eventId,
        updated[0]!.worker_id,
        JSON.stringify({
          operation: 'worker_confirmation',
          confirmed: dto.confirmed,
          channel: dto.channel,
          remarkAudioRef: dto.remarkAudioRef ?? null,
        }),
      ],
    );

    if (!dto.confirmed) {
      this.log.warn(
        `Worker DISPUTED attendance ${eventId} via ${dto.channel} — raise a dispute ticket`,
      );
    }

    return { confirmed: dto.confirmed, flagged: !dto.confirmed };
  }

  /**
   * The worker's own days, for him to confirm or dispute — SRS R10.
   *
   * Scoped by worker_id from the token rather than by a path parameter, so
   * there is no id for anyone to substitute: this query cannot be pointed at
   * another worker's record. Site and employer names come along because
   * "which of my three sites was that?" is the first question a worker asks
   * of a day he does not recognise.
   */
  async workerOwnDays(workerId: string, from: string, to: string) {
    const rows = await this.db.query<{
      id: string;
      work_date: string;
      status: string;
      hours_worked: string;
      overtime_hours: string;
      site_name: string;
      worker_confirmed: boolean | null;
    }>(
      `SELECT a.id,
              a.work_date::text AS work_date,
              a.status::text    AS status,
              a.hours_worked::text   AS hours_worked,
              a.overtime_hours::text AS overtime_hours,
              s.name AS site_name,
              a.worker_confirmed
         FROM attendance_event a
         JOIN site s ON s.id = a.site_id
        WHERE a.worker_id = $1
          AND a.work_date BETWEEN $2::date AND $3::date
        ORDER BY a.work_date DESC`,
      [workerId, from, to],
    );

    return rows.map((r) => ({
      attendanceId: r.id,
      workDate: r.work_date,
      status: r.status,
      hoursWorked: Number(r.hours_worked),
      overtimeHours: Number(r.overtime_hours),
      siteName: r.site_name,
      // Tri-state on purpose. Null is "not yet answered", which is a different
      // thing from "answered no", and only one of the two is a fraud signal.
      workerConfirmed: r.worker_confirmed,
    }));
  }

  /** Live headcount for a site on a date. */
  async siteHeadcount(siteId: string, date: string) {
    const row = await this.db.queryOne<{
      deployed: string;
      present: string;
      induction_pending: string;
      flagged: string;
    }>(
      `SELECT
         (SELECT count(*) FROM deployment
           WHERE site_id = $1 AND status = 'ACTIVE')::text AS deployed,
         (SELECT count(*) FROM attendance_event
           WHERE site_id = $1 AND work_date = $2::date
             AND status IN ('PRESENT','HALF_DAY'))::text AS present,
         (SELECT count(*) FROM deployment
           WHERE site_id = $1 AND status = 'ACTIVE'
             AND induction_completed_at IS NULL)::text AS induction_pending,
         (SELECT count(*) FROM attendance_event
           WHERE site_id = $1 AND work_date = $2::date
             AND anomaly_flags <> '{}')::text AS flagged`,
      [siteId, date],
    );
    return {
      siteId,
      date,
      deployedCount: Number(row?.deployed ?? 0),
      presentToday: Number(row?.present ?? 0),
      inductionPending: Number(row?.induction_pending ?? 0),
      flaggedToday: Number(row?.flagged ?? 0),
    };
  }
}
