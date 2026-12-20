import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import { ScopeService } from '../authz/scope.service';
import { str, nstr } from '../common/row';
import type { Principal } from '../auth/token.service';
import type {
  CreateDeploymentDto,
  CreateGangDto,
  CreateOrganisationDto,
  CreateProjectDto,
  CreateSiteDto,
  EndDeploymentDto,
} from './onboarding.dto';

@Injectable()
export class OnboardingService {
  private readonly log = new Logger(OnboardingService.name);

  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  /* ─────────────────────────── organisations ─────────────────────────── */

  /**
   * Create an organisation.
   *
   * A principal employer may only be created by platform staff — it is the
   * root of a billing and liability chain, not a self-service object. Anyone
   * with rights inside a chain may add contractors beneath their own node.
   */
  async createOrganisation(
    dto: CreateOrganisationDto,
    principal: Principal,
  ): Promise<Record<string, unknown>> {
    if (dto.orgType === 'PRINCIPAL_EMPLOYER' && principal.role !== 'PLATFORM_ADMIN') {
      throw new ProblemException(
        'FORBIDDEN', 403,
        'Not permitted',
        'A principal employer can only be created by platform staff.',
      );
    }

    if (dto.parentId) {
      // You may only attach a contractor beneath something you can already see.
      const visible = await this.scope.visibleOrganisations(principal);
      if (visible !== 'ALL' && !visible.includes(dto.parentId)) {
        throw new ProblemException(
          'FORBIDDEN', 403,
          'Not permitted',
          'The parent organisation is outside your chain.',
        );
      }
    }

    const row = await this.db.queryOne<Record<string, unknown>>(
      `INSERT INTO organisation
         (legal_name, display_name, org_type, parent_id, cin, pan, gstin, state,
          licence_number, licence_expiry, contact_name, contact_mobile, contact_email)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12,$13)
       RETURNING id, legal_name, org_type, parent_id, state, licence_number,
                 licence_expiry, created_at`,
      [
        dto.legalName, dto.displayName ?? null, dto.orgType, dto.parentId ?? null,
        dto.cin ?? null, dto.pan ?? null, dto.gstin ?? null, dto.state,
        dto.licenceNumber ?? null, dto.licenceExpiry ?? null,
        dto.contactName ?? null, dto.contactMobile ?? null, dto.contactEmail ?? null,
      ],
    );

    await this.audit(principal, 'organisation', str(row!, 'id'), 'create');
    this.log.log(`Created ${dto.orgType} "${dto.legalName}"`);
    return this.camel(row!);
  }

  async listOrganisations(principal: Principal): Promise<Record<string, unknown>[]> {
    const filter = await this.scope.sqlFilter(principal, 'o.id', 1);
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT o.id, o.legal_name, o.org_type, o.parent_id, o.state,
              o.licence_number, o.licence_expiry, o.is_active, o.created_at
         FROM organisation o
        WHERE ${filter.sql}
        ORDER BY o.org_type, o.legal_name`,
      filter.params,
    );
    return rows.map((r) => this.camel(r));
  }

  /* ─────────────────────────── projects ─────────────────────────── */

  async createProject(dto: CreateProjectDto, principal: Principal) {
    await this.assertOrgInChain(principal, dto.employerId);

    const row = await this.db.queryOne<Record<string, unknown>>(
      `INSERT INTO project (employer_id, name, code, start_date, end_date)
       VALUES ($1,$2,$3,$4::date,$5::date)
       RETURNING id, employer_id, name, code, start_date, end_date, created_at`,
      [dto.employerId, dto.name, dto.code ?? null, dto.startDate ?? null, dto.endDate ?? null],
    );
    await this.audit(principal, 'project', str(row!, 'id'), 'create');
    return this.camel(row!);
  }

  /* ─────────────────────────── sites ─────────────────────────── */

  /**
   * Create a site with its geo-fence.
   *
   * Coordinates are passed as bound numeric arrays and the polygon is built in
   * SQL, so no coordinate string is ever assembled in application code.
   */
  async createSite(dto: CreateSiteDto, principal: Principal) {
    await this.assertOrgInChain(principal, dto.employerId);

    // Drop a trailing closing point if the client sent a closed ring; the
    // Postgres polygon type closes implicitly.
    const ring = [...dto.geofence];
    const first = ring[0]!;
    const last = ring[ring.length - 1]!;
    if (ring.length > 3 && first[0] === last[0] && first[1] === last[1]) {
      ring.pop();
    }
    const lons = ring.map((p) => p[0]);
    const lats = ring.map((p) => p[1]);

    const row = await this.db.queryOne<Record<string, unknown>>(
      `INSERT INTO site
         (employer_id, project_id, name, address_line, district, state,
          geofence, geofence_buffer_m, wage_cycle, wage_due_day, opened_on)
       VALUES ($1,$2,$3,$4,$5,$6,
               polygon_from_points($7::float8[], $8::float8[]),
               $9,$10,$11, CURRENT_DATE)
       RETURNING id, employer_id, project_id, name, district, state,
                 geofence_buffer_m, wage_cycle, wage_due_day, status, created_at`,
      [
        dto.employerId, dto.projectId ?? null, dto.name, dto.addressLine ?? null,
        dto.district, dto.state, lons, lats,
        dto.geofenceBufferM, dto.wageCycle, dto.wageDueDay,
      ],
    );
    await this.audit(principal, 'site', str(row!, 'id'), 'create');
    this.log.log(`Created site "${dto.name}" with a ${ring.length}-point geo-fence`);
    return { ...this.camel(row!), geofencePoints: ring.length };
  }

  async listSites(principal: Principal, employerId?: string) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (employerId) {
      params.push(employerId);
      where.push(`s.employer_id = $${params.length}`);
    }
    // A contractor sees a site if they have workers on it, even though the
    // site belongs to the principal employer above them.
    const filter = await this.scope.sqlFilter(principal, 's.employer_id', params.length + 1);
    params.push(...filter.params);
    // Mirrors ScopeService.assertCanAccessSite: a contractor sees a site they
    // are engaged on via a gang, or already have workers on.
    const visibleClause =
      filter.sql === 'TRUE' || filter.sql === 'FALSE'
        ? filter.sql
        : `(${filter.sql}
             OR EXISTS (SELECT 1 FROM gang g
                         WHERE g.site_id = s.id
                           AND g.contractor_id = ANY($${params.length}::uuid[])
                           AND g.is_active)
             OR EXISTS (SELECT 1 FROM deployment d
                         WHERE d.site_id = s.id
                           AND d.contractor_id = ANY($${params.length}::uuid[])))`;
    where.push(visibleClause);

    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT s.id, s.employer_id, s.name, s.district, s.state, s.status,
              s.wage_cycle, s.wage_due_day, s.geofence_buffer_m, s.created_at,
              (SELECT count(*) FROM deployment d
                WHERE d.site_id = s.id AND d.status = 'ACTIVE')::int AS active_workers
         FROM site s
        WHERE ${where.join(' AND ')}
        ORDER BY s.created_at DESC`,
      params,
    );
    return rows.map((r) => this.camel(r));
  }

  /* ─────────────────────────── gangs ─────────────────────────── */

  async createGang(dto: CreateGangDto, principal: Principal) {
    await this.scope.assertCanAccessSite(principal, dto.siteId);
    await this.assertOrgInChain(principal, dto.contractorId);

    const row = await this.db.queryOne<Record<string, unknown>>(
      `INSERT INTO gang (site_id, contractor_id, name, trade, supervisor_id)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id, site_id, contractor_id, name, trade, supervisor_id, created_at`,
      [dto.siteId, dto.contractorId, dto.name, dto.trade ?? null, dto.supervisorId ?? null],
    );
    await this.audit(principal, 'gang', str(row!, 'id'), 'create');
    return this.camel(row!);
  }

  /* ─────────────────────────── deployments ─────────────────────────── */

  /**
   * Deploy a worker to a site.
   *
   * Two guarantees fire here, both in the database:
   *   * the agreed rate must meet the notified minimum for the state, zone,
   *     scheduled employment and skill grade on the start date
   *   * the worker cannot already hold an overlapping active deployment
   *
   * The applicable floor and its notification reference are snapshotted onto
   * the row as evidence, even if the rate is later revised.
   */
  async createDeployment(dto: CreateDeploymentDto, principal: Principal) {
    await this.scope.assertCanAccessSite(principal, dto.siteId);
    await this.assertOrgInChain(principal, dto.contractorId);

    const row = await this.db.queryOne<Record<string, unknown>>(
      `INSERT INTO deployment
         (worker_id, site_id, contractor_id, gang_id, trade, scheduled_employment,
          zone, skill_grade, wage_basis, rate_paise, start_date, end_date,
          induction_completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12::date,$13)
       RETURNING id, worker_id, site_id, contractor_id, trade, skill_grade,
                 wage_basis, rate_paise::text, start_date, end_date, status,
                 min_wage_at_start_paise::text, min_wage_notification, created_at`,
      [
        dto.workerId, dto.siteId, dto.contractorId, dto.gangId ?? null,
        dto.trade, dto.scheduledEmployment, dto.zone, dto.skillGrade,
        dto.wageBasis, dto.ratePaise, dto.startDate, dto.endDate ?? null,
        dto.inductionCompleted ? new Date().toISOString() : null,
      ],
    );

    await this.db.query(
      `UPDATE worker SET status = 'DEPLOYED' WHERE id = $1 AND status = 'ACTIVE'`,
      [dto.workerId],
    );
    await this.audit(principal, 'deployment', str(row!, 'id'), 'create');

    return {
      ...this.camel(row!),
      ratePaise: Number(str(row!, 'rate_paise')),
      minWageAtStartPaise: Number(nstr(row!, 'min_wage_at_start_paise') ?? 0),
    };
  }

  async endDeployment(id: string, dto: EndDeploymentDto, principal: Principal) {
    await this.scope.assertCanAccessDeployment(principal, id);

    const row = await this.db.queryOne<Record<string, unknown>>(
      `UPDATE deployment
          SET end_date = $2::date, status = 'ENDED'
        WHERE id = $1 AND status = 'ACTIVE'
        RETURNING id, worker_id, end_date, status`,
      [id, dto.endDate],
    );
    if (!row) {
      throw ProblemException.notFound('Active deployment', id);
    }
    await this.audit(principal, 'deployment', id, 'end', { reason: dto.reason ?? null });
    return this.camel(row);
  }

  /* ─────────────────────────── helpers ─────────────────────────── */

  /** The organisation must be inside this principal's chain. */
  private async assertOrgInChain(principal: Principal, orgId: string): Promise<void> {
    const visible = await this.scope.visibleOrganisations(principal);
    if (visible === 'ALL') return;
    if (!visible.includes(orgId)) {
      throw new ProblemException(
        'FORBIDDEN', 403, 'Not permitted',
        'That organisation is outside your chain.',
      );
    }
  }

  private async audit(
    principal: Principal,
    subjectType: string,
    subjectId: string,
    operation: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO audit_log
         (actor_id, actor_role, action, subject_type, subject_id, detail)
       VALUES ($1::uuid, $2, 'WRITE', $3, $4::text, $5::jsonb)`,
      [
        principal.userId, principal.role, subjectType, subjectId,
        JSON.stringify({ operation, ...extra }),
      ],
    );
  }

  /** snake_case rows to camelCase responses. */
  private camel(row: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
    }
    return out;
  }
}
