import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import { nstr, str } from '../common/row';
import type { EnrolWorkerDto, ListWorkersQuery } from './workers.dto';
import { ScopeService } from '../authz/scope.service';
import type { Principal } from '../auth/token.service';

export interface WorkerSummary {
  id: string;
  shramikId: string;
  fullName: string;
  mobile: string;
  homeDistrict: string;
  homeState: string;
  eshramUan: string | null;
  status: string;
  verificationStatus: string;
  primarySkillGrade: string;
  createdAt: string;
}

export interface DuplicateCandidate {
  workerId: string;
  shramikId: string;
  fullName: string;
  matchedOn: string[];
}

@Injectable()
export class WorkersService {
  private readonly log = new Logger(WorkersService.name);

  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  /**
   * Enrol a worker and record consent in one transaction.
   *
   * Either both land or neither does: a worker record without a consent
   * artefact would be a DPDP violation sitting in the database, so the
   * atomicity here is a compliance property, not a convenience.
   */
  async enrol(dto: EnrolWorkerDto, actorId: string): Promise<WorkerSummary> {
    const dupes = await this.findDuplicates(dto);
    if (dupes.length > 0) {
      throw new ProblemException(
        'DUPLICATE_WORKER',
        409,
        'A worker with these details may already exist',
        `Found ${dupes.length} possible match(es). Review before enrolling again.`,
      );
    }

    return this.db.transaction(async (client) => {
      const workerRes = await client.query<{
        id: string;
        shramik_id: string;
        created_at: string;
      }>(
        `INSERT INTO worker (
           shramik_id, full_name, mobile, alternate_mobile, date_of_birth,
           gender, language, home_district, home_state, eshram_uan, photo_ref,
           emergency_name, emergency_mobile, emergency_relationship,
           enrolled_by, status)
         VALUES (
           generate_shramik_id($1), $2, $3, $4, $5::date,
           $6, $7, $8, $1, $9, $10,
           $11, $12, $13,
           $14, 'PENDING_VERIFICATION')
         RETURNING id, shramik_id, created_at`,
        [
          dto.homeState,
          dto.fullName,
          dto.mobile,
          dto.alternateMobile ?? null,
          dto.dateOfBirth,
          dto.gender,
          dto.language,
          dto.homeDistrict,
          dto.eshramUan ?? null,
          dto.photoRef ?? null,
          dto.emergencyName ?? null,
          dto.emergencyMobile ?? null,
          dto.emergencyRelationship ?? null,
          actorId,
        ],
      );

      const worker = workerRes.rows[0]!;

      await client.query(
        `INSERT INTO consent_record
           (worker_id, purpose, notice_version, language, granted_via, artefact_ref)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          worker.id,
          dto.consent.purpose,
          dto.consent.noticeVersion,
          dto.consent.language,
          dto.consent.grantedVia,
          dto.consent.artefactRef,
        ],
      );

      await client.query(
        // worker.id is bound twice: subject_id is text, worker_id is uuid.
        `INSERT INTO audit_log
           (actor_id, action, subject_type, subject_id, worker_id, purpose, detail)
         VALUES ($1::uuid, 'WRITE', 'worker', $2::text, $3::uuid, $4, $5::jsonb)`,
        [
          actorId,
          worker.id,
          worker.id,
          dto.consent.purpose,
          JSON.stringify({ operation: 'enrol', channel: dto.consent.grantedVia }),
        ],
      );

      this.log.log(`Enrolled worker ${worker.shramik_id}`);

      return {
        id: worker.id,
        shramikId: worker.shramik_id,
        fullName: dto.fullName,
        mobile: dto.mobile,
        homeDistrict: dto.homeDistrict,
        homeState: dto.homeState,
        eshramUan: dto.eshramUan ?? null,
        status: 'PENDING_VERIFICATION',
        verificationStatus: 'UNVERIFIED',
        primarySkillGrade: 'L0',
        createdAt: worker.created_at,
      };
    });
  }

  /**
   * Duplicate detection before enrolment.
   *
   * Site turnover is constant and the same worker returns under slightly
   * different spellings. A duplicate record fragments his work history, which
   * is the one asset the platform exists to give him — so this check protects
   * the worker, not the database.
   */
  async findDuplicates(dto: {
    mobile: string;
    fullName: string;
    dateOfBirth: string;
    eshramUan?: string | undefined;
  }): Promise<DuplicateCandidate[]> {
    const rows = await this.db.query<{
      id: string;
      shramik_id: string;
      full_name: string;
      by_mobile: boolean;
      by_eshram: boolean;
      by_name_dob: boolean;
    }>(
      `SELECT id, shramik_id, full_name,
              (mobile = $1)                                  AS by_mobile,
              ($4::text IS NOT NULL AND eshram_uan = $4)      AS by_eshram,
              (lower(full_name) = lower($2)
                 AND date_of_birth = $3::date)                AS by_name_dob
         FROM worker
        WHERE mobile = $1
           OR ($4::text IS NOT NULL AND eshram_uan = $4)
           OR (lower(full_name) = lower($2) AND date_of_birth = $3::date)
        LIMIT 10`,
      [dto.mobile, dto.fullName, dto.dateOfBirth, dto.eshramUan ?? null],
    );

    return rows.map((r) => {
      const matchedOn: string[] = [];
      if (r.by_mobile) matchedOn.push('MOBILE');
      if (r.by_eshram) matchedOn.push('ESHRAM_UAN');
      if (r.by_name_dob) matchedOn.push('NAME_DOB');
      return {
        workerId: r.id,
        shramikId: r.shramik_id,
        fullName: r.full_name,
        matchedOn,
      };
    });
  }

  async findById(id: string): Promise<WorkerSummary> {
    const row = await this.db.queryOne<Record<string, string | null>>(
      `SELECT id, shramik_id, full_name, mobile, home_district, home_state,
              eshram_uan, status, verification_status, primary_skill_grade,
              created_at
         FROM worker WHERE id = $1`,
      [id],
    );
    if (!row) throw ProblemException.notFound('Worker', id);
    return this.toSummary(row);
  }

  /**
   * List workers visible to this principal.
   *
   * The scope filter is NOT optional. An unscoped list would expose one
   * employer's workforce to another, which is both a commercial breach and a
   * blacklisting risk for the worker.
   */
  async list(
    q: ListWorkersQuery,
    principal: Principal,
  ): Promise<{ items: WorkerSummary[]; nextCursor: string | null }> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (principal.role === 'WORKER') {
      // A worker sees only themselves.
      params.push(principal.workerId);
      where.push(`w.id = $${params.length}`);
    } else {
      const visible = await this.scope.visibleOrganisations(principal);
      if (visible !== 'ALL') {
        if (visible.length === 0) {
          return { items: [], nextCursor: null };
        }
        params.push(visible);
        where.push(`EXISTS (SELECT 1 FROM deployment d
                             JOIN site s ON s.id = d.site_id
                            WHERE d.worker_id = w.id
                              AND (d.contractor_id = ANY($${params.length}::uuid[])
                                   OR s.employer_id = ANY($${params.length}::uuid[])))`);
      }
    }

    if (q.siteId) {
      params.push(q.siteId);
      where.push(`EXISTS (SELECT 1 FROM deployment d
                           WHERE d.worker_id = w.id AND d.site_id = $${params.length}
                             AND d.status = 'ACTIVE')`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`w.status = $${params.length}`);
    }
    if (q.cursor) {
      params.push(q.cursor);
      where.push(`w.created_at < $${params.length}::timestamptz`);
    }
    params.push(q.limit + 1);

    const rows = await this.db.query<Record<string, string | null>>(
      `SELECT w.id, w.shramik_id, w.full_name, w.mobile, w.home_district,
              w.home_state, w.eshram_uan, w.status, w.verification_status,
              w.primary_skill_grade, w.created_at
         FROM worker w
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY w.created_at DESC
        LIMIT $${params.length}`,
      params,
    );

    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;

    return {
      items: page.map((row) => this.toSummary(row)),
      nextCursor: hasMore ? str(page[page.length - 1]!, 'created_at') : null,
    };
  }

  private toSummary(row: Record<string, unknown>): WorkerSummary {
    return {
      id: str(row, 'id'),
      shramikId: str(row, 'shramik_id'),
      fullName: str(row, 'full_name'),
      mobile: str(row, 'mobile'),
      homeDistrict: str(row, 'home_district'),
      homeState: str(row, 'home_state'),
      eshramUan: nstr(row, 'eshram_uan'),
      status: str(row, 'status'),
      verificationStatus: str(row, 'verification_status'),
      primarySkillGrade: str(row, 'primary_skill_grade'),
      createdAt: str(row, 'created_at'),
    };
  }
}
