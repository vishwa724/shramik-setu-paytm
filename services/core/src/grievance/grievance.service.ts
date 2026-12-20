import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import type { Principal } from '../auth/token.service';
import { ScopeService } from '../authz/scope.service';
import type { RaiseGrievanceDto, UpdateGrievanceDto } from './grievance.dto';

interface GrievanceRow {
  [column: string]: unknown;
  id: string;
  reference: string;
  worker_id: string;
  worker_name: string;
  shramik_id: string;
  site_id: string | null;
  site_name: string | null;
  contractor_id: string | null;
  contractor_name: string | null;
  employer_id: string | null;
  category: string;
  status: string;
  description: string | null;
  audio_ref: string | null;
  language: string;
  raised_channel: string;
  disclosed_to_contractor: boolean;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

/**
 * Grievances.
 *
 * The load-bearing rule lives in {@link visibilityClause}: a grievance is
 * almost always about the contractor who employs the complainant, so the
 * contractor does not see it until somebody deliberately directs it to them.
 * Everything else here is bookkeeping.
 */
@Injectable()
export class GrievanceService {
  private readonly log = new Logger(GrievanceService.name);

  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  /* ─────────────────────────── raising ─────────────────────────── */

  async raise(dto: RaiseGrievanceDto, principal: Principal) {
    // A worker files as himself, full stop. Only the roles that legitimately
    // act for someone else may name a different worker.
    const actingForAnother =
      principal.role !== 'WORKER' && Boolean(dto.workerId);
    const workerId = actingForAnother ? dto.workerId! : principal.workerId;

    if (!workerId) {
      throw ProblemException.validation(
        'This account is not linked to a worker record',
      );
    }
    if (actingForAnother) {
      await this.scope.assertCanAccessWorker(principal, workerId);
    }

    // Site and contractor are derived, never taken from the caller. A worker
    // does not know his contractor's organisation id, and a caller who does
    // must not get to choose which employer sees the complaint.
    const context = await this.db.queryOne<{
      deployment_id: string | null;
      site_id: string | null;
      contractor_id: string | null;
      employer_id: string | null;
    }>(
      `SELECT d.id AS deployment_id, d.site_id, d.contractor_id, s.employer_id
         FROM deployment d
         JOIN site s ON s.id = d.site_id
        WHERE d.worker_id = $1
          AND ($2::uuid IS NULL OR d.id = $2)
          AND ($3::uuid IS NULL OR d.site_id = $3)
        ORDER BY (d.status = 'ACTIVE') DESC, d.created_at DESC
        LIMIT 1`,
      [workerId, dto.deploymentId ?? null, dto.siteId ?? null],
    );

    const row = await this.db.queryOne<{ id: string; reference: string }>(
      `INSERT INTO grievance
         (reference, worker_id, deployment_id, site_id, contractor_id, employer_id,
          category, description, audio_ref, language, raised_by, raised_channel)
       VALUES (next_grievance_reference(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id, reference`,
      [
        workerId,
        context?.deployment_id ?? null,
        context?.site_id ?? null,
        context?.contractor_id ?? null,
        context?.employer_id ?? null,
        dto.category,
        dto.description ?? null,
        dto.audioRef ?? null,
        dto.language,
        principal.userId,
        dto.channel,
      ],
    );

    await this.db.query(
      `INSERT INTO grievance_event (grievance_id, actor_id, to_status, note, audio_ref)
       VALUES ($1, $2, 'OPEN', $3, $4)`,
      [row!.id, principal.userId, dto.description ?? null, dto.audioRef ?? null],
    );

    // Deliberately does not log the description. A grievance about harassment
    // must not end up readable in an application log.
    this.log.log(`Grievance ${row!.reference} raised (${dto.category})`);

    return {
      id: row!.id,
      reference: row!.reference,
      status: 'OPEN',
      // The one thing the worker needs to remember, and the one thing an IVR
      // has to read back to him.
      message: `Your complaint number is ${row!.reference}`,
    };
  }

  /* ─────────────────────────── reading ─────────────────────────── */

  /**
   * Who may see which grievance.
   *
   * A worker sees his own. The employer above the site sees everything raised
   * on it, immediately. The contractor sees only what has been disclosed to
   * them — because the contractor is usually the subject of the complaint, and
   * a complaints box the accused reads first is a list of people to punish.
   */
  private async visibilityClause(
    principal: Principal,
    params: unknown[],
  ): Promise<string> {
    if (principal.role === 'PLATFORM_ADMIN' || principal.role === 'OMBUDSMAN') {
      return 'TRUE';
    }

    if (principal.role === 'WORKER') {
      if (!principal.workerId) return 'FALSE';
      params.push(principal.workerId);
      return `g.worker_id = $${params.length}`;
    }

    const visible = await this.scope.visibleOrganisations(principal);
    if (visible === 'ALL') return 'TRUE';
    if (visible.length === 0) return 'FALSE';

    params.push(visible);
    const idx = params.length;

    if (principal.role === 'CONTRACTOR_ADMIN' || principal.role === 'SUPERVISOR') {
      return `(g.contractor_id = ANY($${idx}::uuid[]) AND g.disclosed_to_contractor)`;
    }
    // Employer admin, compliance manager, field agent: everything on their sites.
    return `(g.employer_id = ANY($${idx}::uuid[]) OR g.contractor_id = ANY($${idx}::uuid[]))`;
  }

  async list(
    principal: Principal,
    opts: { status?: string; siteId?: string; limit: number },
  ) {
    const params: unknown[] = [];
    const where = [await this.visibilityClause(principal, params)];

    if (opts.status) {
      params.push(opts.status);
      where.push(`g.status = $${params.length}::grievance_status`);
    }
    if (opts.siteId) {
      params.push(opts.siteId);
      where.push(`g.site_id = $${params.length}`);
    }
    if (where[0] === 'FALSE') return { items: [], openTotal: 0 };

    params.push(opts.limit);

    const rows = await this.db.query<GrievanceRow>(
      `SELECT g.id, g.reference, g.worker_id, w.full_name AS worker_name,
              w.shramik_id, g.site_id, s.name AS site_name,
              g.contractor_id, con.legal_name AS contractor_name, g.employer_id,
              g.category::text, g.status::text, g.description, g.audio_ref,
              g.language, g.raised_channel, g.disclosed_to_contractor,
              g.created_at, g.updated_at, g.resolved_at
         FROM grievance g
         JOIN worker w ON w.id = g.worker_id
         LEFT JOIN site s ON s.id = g.site_id
         LEFT JOIN organisation con ON con.id = g.contractor_id
        WHERE ${where.join(' AND ')}
        ORDER BY g.created_at DESC
        LIMIT $${params.length}`,
      params,
    );

    return {
      items: rows.map((r) => this.present(r)),
      openTotal: rows.filter((r) =>
        ['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS'].includes(r.status),
      ).length,
    };
  }

  async byId(principal: Principal, id: string) {
    const params: unknown[] = [];
    const clause = await this.visibilityClause(principal, params);
    if (clause === 'FALSE') throw ProblemException.notFound('Grievance', id);

    params.push(id);
    const row = await this.db.queryOne<GrievanceRow>(
      `SELECT g.id, g.reference, g.worker_id, w.full_name AS worker_name,
              w.shramik_id, g.site_id, s.name AS site_name,
              g.contractor_id, con.legal_name AS contractor_name, g.employer_id,
              g.category::text, g.status::text, g.description, g.audio_ref,
              g.language, g.raised_channel, g.disclosed_to_contractor,
              g.created_at, g.updated_at, g.resolved_at
         FROM grievance g
         JOIN worker w ON w.id = g.worker_id
         LEFT JOIN site s ON s.id = g.site_id
         LEFT JOIN organisation con ON con.id = g.contractor_id
        WHERE ${clause} AND g.id = $${params.length}`,
      params,
    );
    // Not "forbidden". A contractor probing for grievances about himself must
    // not be able to tell "exists but hidden from you" from "does not exist".
    if (!row) throw ProblemException.notFound('Grievance', id);

    const history = await this.db.query<{
      at: string;
      from_status: string | null;
      to_status: string;
      note: string | null;
      actor_name: string | null;
    }>(
      `SELECT e.at, e.from_status::text, e.to_status::text, e.note,
              u.full_name AS actor_name
         FROM grievance_event e
         LEFT JOIN app_user u ON u.id = e.actor_id
        WHERE e.grievance_id = $1
        ORDER BY e.at`,
      [id],
    );

    return {
      ...this.present(row),
      history: history.map((h) => ({
        at: h.at,
        fromStatus: h.from_status,
        toStatus: h.to_status,
        note: h.note,
        actorName: h.actor_name,
      })),
    };
  }

  /* ─────────────────────────── moving it along ─────────────────────────── */

  async update(principal: Principal, id: string, dto: UpdateGrievanceDto) {
    // Read through the same visibility rule, so a contractor cannot resolve a
    // grievance that has not been shown to him.
    const current = await this.byId(principal, id);

    if (principal.role === 'WORKER') {
      // A worker may withdraw his own complaint and nothing else. Letting him
      // mark it RESOLVED would be an invitation to have it marked for him.
      if (dto.status !== 'WITHDRAWN') {
        throw ProblemException.validation(
          'A worker may withdraw a grievance, but not decide it',
        );
      }
    }

    const row = await this.db.queryOne<{ id: string }>(
      `UPDATE grievance
          SET status = $2::grievance_status,
              assigned_to = COALESCE($3, assigned_to)
        WHERE id = $1
        RETURNING id`,
      [id, dto.status, dto.assignedTo ?? null],
    );
    if (!row) throw ProblemException.notFound('Grievance', id);

    await this.db.query(
      `INSERT INTO grievance_event
         (grievance_id, actor_id, from_status, to_status, note, audio_ref)
       VALUES ($1, $2, $3::grievance_status, $4::grievance_status, $5, $6)`,
      [
        id,
        principal.userId,
        current.status,
        dto.status,
        dto.note ?? null,
        dto.audioRef ?? null,
      ],
    );

    return { id, status: dto.status, previousStatus: current.status };
  }

  /**
   * Show the contractor the complaint, so they can answer it.
   *
   * One-way on purpose. Once a contractor has seen a grievance, hiding it
   * again protects nobody and only makes the history dishonest.
   */
  async discloseToContractor(principal: Principal, id: string, note?: string) {
    if (!['EMPLOYER_ADMIN', 'COMPLIANCE_MANAGER', 'OMBUDSMAN', 'PLATFORM_ADMIN']
      .includes(principal.role)) {
      throw ProblemException.validation(
        'Only the principal employer or the ombudsman may direct a grievance to a contractor',
      );
    }
    await this.byId(principal, id);

    const row = await this.db.queryOne<{ id: string; status: string }>(
      `UPDATE grievance
          SET disclosed_to_contractor = true,
              disclosed_at = COALESCE(disclosed_at, now())
        WHERE id = $1
        RETURNING id, status::text`,
      [id],
    );
    if (!row) throw ProblemException.notFound('Grievance', id);

    await this.db.query(
      `INSERT INTO grievance_event (grievance_id, actor_id, from_status, to_status, note)
       VALUES ($1, $2, $3::grievance_status, $3::grievance_status, $4)`,
      [id, principal.userId, row.status, note ?? 'Directed to the contractor to answer'],
    );

    return { id, disclosedToContractor: true };
  }

  private present(r: GrievanceRow) {
    return {
      id: r.id,
      reference: r.reference,
      workerId: r.worker_id,
      workerName: r.worker_name,
      shramikId: r.shramik_id,
      siteId: r.site_id,
      siteName: r.site_name,
      contractorId: r.contractor_id,
      contractorName: r.contractor_name,
      category: r.category,
      status: r.status,
      description: r.description,
      // The presence of a recording, not the recording. Fetching audio is a
      // separate, separately-audited request.
      hasAudio: Boolean(r.audio_ref),
      language: r.language,
      raisedChannel: r.raised_channel,
      disclosedToContractor: r.disclosed_to_contractor,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      resolvedAt: r.resolved_at,
    };
  }
}
