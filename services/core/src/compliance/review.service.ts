import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import { ScopeService } from '../authz/scope.service';
import { formatRupees, fromDbBigint } from '../common/money';
import { str, nstr } from '../common/row';
import type { Principal } from '../auth/token.service';

export type ReviewOutcome =
  | 'LEGITIMATE'
  | 'CORRECTED'
  | 'SUSPECTED_FRAUD'
  | 'UNRESOLVED';

export interface FlaggedAttendance {
  id: string;
  workDate: string;
  workerName: string;
  shramikId: string;
  contractorName: string;
  siteName: string;
  status: string;
  hoursWorked: number;
  anomalyFlags: string[];
  /** What each flag actually means, in plain language. */
  explanations: string[];
  capturedAt: string;
  syncedAt: string;
  geoAccuracyM: number | null;
  accruedDisplay: string;
  workerConfirmed: boolean | null;
  reviewedAt: string | null;
  reviewOutcome: ReviewOutcome | null;
}

/**
 * Plain-language explanations.
 *
 * A compliance manager is not a systems engineer. "OUTSIDE_GEOFENCE" tells her
 * nothing actionable; "marked 4 km from the site — the worker may have been
 * sent elsewhere" tells her what to go and ask.
 */
const FLAG_EXPLANATIONS: Record<string, string> = {
  OUTSIDE_GEOFENCE:
    'Marked away from the site boundary. Often legitimate — a worker sent to ' +
    'another location — but worth asking the supervisor.',
  MASS_MARKING:
    'A large gang was marked unusually fast. Could be a practised supervisor, ' +
    'or could be marking without looking.',
  BACKDATED:
    'Synced well after the shift. Normal after a spell with no signal; ' +
    'suspicious if the device had coverage all along.',
  DUPLICATE_ACROSS_SITES:
    'This worker was also marked present at another site the same day. One of ' +
    'the two is wrong.',
  LIVENESS_FAILED:
    'The sampled selfie did not pass the liveness check. Usually a bad photo; ' +
    'occasionally someone marking for an absent colleague.',
  FACE_MISMATCH:
    'The selfie did not match the enrolled photo for this worker.',
  IMPOSSIBLE_TRAVEL:
    'The distance from the previous mark could not be covered in the time ' +
    'between them.',
  DEVICE_ANOMALY:
    'This device has been marking across unrelated sites.',
  LOW_GPS_ACCURACY:
    'The location fix was poor, so the geo-fence check is unreliable. Not ' +
    'evidence of anything by itself.',
};

@Injectable()
export class ReviewService {
  private readonly log = new Logger(ReviewService.name);

  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  /**
   * The anomaly review queue.
   *
   * A flag nobody looks at is worse than no flag: it lets the platform claim
   * it detects ghost workers while detecting nothing. This is the queue that
   * makes the claim real.
   */
  async flagged(
    principal: Principal,
    opts: {
      siteId?: string | undefined;
      from?: string | undefined;
      to?: string | undefined;
      includeReviewed?: boolean | undefined;
      limit: number;
    },
  ): Promise<{ items: FlaggedAttendance[]; unreviewedTotal: number }> {
    if (opts.siteId) {
      await this.scope.assertCanAccessSite(principal, opts.siteId);
    }

    const params: unknown[] = [];
    const where = [`a.anomaly_flags <> '{}'`];

    if (opts.siteId) {
      params.push(opts.siteId);
      where.push(`a.site_id = $${params.length}`);
    }
    if (opts.from) {
      params.push(opts.from);
      where.push(`a.work_date >= $${params.length}::date`);
    }
    if (opts.to) {
      params.push(opts.to);
      where.push(`a.work_date <= $${params.length}::date`);
    }
    if (!opts.includeReviewed) {
      where.push('a.reviewed_at IS NULL');
    }

    const filter = await this.scope.sqlFilter(principal, 's.employer_id', params.length + 1);
    if (filter.sql === 'FALSE') {
      return { items: [], unreviewedTotal: 0 };
    }
    if (filter.sql !== 'TRUE') {
      params.push(...filter.params);
      const idx = params.length;
      where.push(`(${filter.sql} OR d.contractor_id = ANY($${idx}::uuid[]))`);
    }

    params.push(opts.limit);

    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT a.id, a.work_date, a.status, a.hours_worked::text,
              a.anomaly_flags::text[] AS anomaly_flags,
              a.captured_at, a.synced_at, a.geo_accuracy_m::text,
              a.worker_confirmed, a.reviewed_at, a.review_outcome::text,
              w.full_name AS worker_name, w.shramik_id,
              con.legal_name AS contractor_name,
              s.name AS site_name,
              COALESCE((
                SELECT SUM(CASE WHEN le.direction = 'CR' THEN le.amount_paise
                                ELSE -le.amount_paise END)
                  FROM ledger_entry le
                 WHERE le.source_type = 'attendance'
                   AND le.source_id = a.id
                   AND le.account_type = 'WORKER_WAGE_PAYABLE'
              ), 0)::text AS accrued_paise
         FROM attendance_event a
         JOIN deployment d   ON d.id = a.deployment_id
         JOIN worker w       ON w.id = a.worker_id
         JOIN site s         ON s.id = a.site_id
         JOIN organisation con ON con.id = d.contractor_id
        WHERE ${where.join(' AND ')}
        ORDER BY a.work_date DESC, a.synced_at DESC
        LIMIT $${params.length}`,
      params,
    );

    // Same scope as the list: a compliance manager must count only the flags
    // they can see. The count ignores includeReviewed, since it is the
    // unreviewed total whatever the list shows.
    const countWhere = [
      ...where.filter((w) => w !== 'a.reviewed_at IS NULL'),
      'a.reviewed_at IS NULL',
    ];
    const countRow = await this.db.queryOne<{ n: string }>(
      `SELECT count(*)::text AS n
         FROM attendance_event a
         JOIN deployment d ON d.id = a.deployment_id
         JOIN site s ON s.id = a.site_id
        WHERE ${countWhere.join(' AND ')}`,
      params.slice(0, -1),
    );

    return {
      items: rows.map((r) => {
        const flags = (r['anomaly_flags'] as string[]) ?? [];
        return {
          id: str(r, 'id'),
          workDate: str(r, 'work_date'),
          workerName: str(r, 'worker_name'),
          shramikId: str(r, 'shramik_id'),
          contractorName: str(r, 'contractor_name'),
          siteName: str(r, 'site_name'),
          status: str(r, 'status'),
          hoursWorked: Number(nstr(r, 'hours_worked') ?? 0),
          anomalyFlags: flags,
          explanations: flags.map(
            (f) => FLAG_EXPLANATIONS[f] ?? 'Flagged for review.',
          ),
          capturedAt: str(r, 'captured_at'),
          syncedAt: str(r, 'synced_at'),
          geoAccuracyM: nstr(r, 'geo_accuracy_m')
            ? Number(nstr(r, 'geo_accuracy_m'))
            : null,
          accruedDisplay: formatRupees(fromDbBigint(nstr(r, 'accrued_paise'))),
          workerConfirmed: r['worker_confirmed'] as boolean | null,
          reviewedAt: nstr(r, 'reviewed_at'),
          reviewOutcome: nstr(r, 'review_outcome') as ReviewOutcome | null,
        };
      }),
      unreviewedTotal: Number(countRow?.n ?? 0),
    };
  }

  /**
   * Record a judgement about a flag.
   *
   * This does NOT change the attendance record or the wage. Whether the day
   * was earned is settled by the ledger; if a correction is needed it is a
   * reversing ledger entry, not an edit here.
   */
  async review(
    principal: Principal,
    eventId: string,
    workDate: string,
    outcome: ReviewOutcome,
    note: string | undefined,
  ) {
    await this.scope.assertCanAccessAttendance(principal, eventId, workDate);

    if (outcome === 'SUSPECTED_FRAUD' && !note?.trim()) {
      // An escalation without a reason is unusable by whoever receives it.
      throw ProblemException.validation(
        'A note is required when escalating a suspected fraud',
      );
    }

    const row = await this.db.queryOne<{ id: string }>(
      `UPDATE attendance_event
          SET reviewed_at = now(), reviewed_by = $3,
              review_outcome = $4::review_outcome, review_note = $5
        WHERE id = $1 AND work_date = $2::date
        RETURNING id`,
      [eventId, workDate, principal.userId, outcome, note ?? null],
    );
    if (!row) throw ProblemException.notFound('Attendance event', eventId);

    await this.db.query(
      `INSERT INTO audit_log
         (actor_id, actor_role, action, subject_type, subject_id, detail)
       VALUES ($1::uuid, $2, 'WRITE', 'attendance_review', $3::text, $4::jsonb)`,
      [
        principal.userId, principal.role, eventId,
        JSON.stringify({ outcome, note: note ?? null, workDate }),
      ],
    );

    if (outcome === 'SUSPECTED_FRAUD') {
      // Deliberately loud. Ghost-worker fraud is the customer's to act on, not
      // ours to adjudicate — but it must not pass quietly.
      this.log.warn(
        `Suspected fraud escalated on attendance ${eventId} by ${principal.userId}`,
      );
    }

    return { id: eventId, outcome, reviewedAt: new Date().toISOString() };
  }

  /** Contractor compliance scorecard for a principal employer. */
  async contractorScores(principal: Principal, from: string, to: string) {
    const visible = await this.scope.visibleOrganisations(principal);
    if (visible !== 'ALL' && visible.length === 0) return [];

    const ids =
      visible === 'ALL'
        ? await this.db
            .query<{ id: string }>(`SELECT id FROM organisation`)
            .then((rows) => rows.map((r) => r.id))
        : visible;

    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM contractor_compliance_score($1::uuid[], $2::date, $3::date)`,
      [ids, from, to],
    );

    return rows.map((r) => ({
      contractorId: str(r, 'contractor_id'),
      contractorName: str(r, 'contractor_name'),
      licenceNumber: nstr(r, 'licence_number'),
      licenceExpiry: nstr(r, 'licence_expiry'),
      activeWorkers: Number(nstr(r, 'active_workers') ?? 0),
      expectedMarks: Number(nstr(r, 'expected_marks') ?? 0),
      actualMarks: Number(nstr(r, 'actual_marks') ?? 0),
      captureRate: Number(nstr(r, 'capture_rate') ?? 0),
      flaggedMarks: Number(nstr(r, 'flagged_marks') ?? 0),
      unreviewedFlags: Number(nstr(r, 'unreviewed_flags') ?? 0),
      minWageBreaches: Number(nstr(r, 'min_wage_breaches') ?? 0),
      workersWithoutInduction: Number(nstr(r, 'workers_without_induction') ?? 0),
      score: Number(nstr(r, 'score') ?? 0),
    }));
  }
}
