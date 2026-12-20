/**
 * Row-level visibility.
 *
 * The rule the business depends on: **nobody sees sideways.** A contractor
 * must never see another contractor's workers, and an employer must never see
 * another employer's chain. Wage data across a labour market is commercially
 * explosive and, for the worker, an invitation to blacklisting.
 *
 * Visibility follows the contractor chain in `organisation.parent_id`:
 *
 *     Meridian Infrastructure (PRINCIPAL_EMPLOYER)   ← EMPLOYER_ADMIN sees all below
 *       ├── Suresh Contractors (CONTRACTOR)          ← CONTRACTOR_ADMIN sees this branch
 *       │     └── Ravi Sub-contractors               ← ...and this
 *       └── Kumar Contractors                        ← invisible to Suresh
 *
 * Every list query must be constrained by `sqlFilter()`. A query that forgets
 * it is a cross-tenant data leak, so the filter returns a fragment that is
 * awkward to omit rather than a flag that is easy to forget.
 */
import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import type { Principal } from '../auth/token.service';

export interface ScopeFilter {
  /** SQL fragment, e.g. `d.contractor_id = ANY($3)`. Never interpolated. */
  sql: string;
  /** Parameter values appended to the caller's list, in order. */
  params: unknown[];
}

@Injectable()
export class ScopeService {
  constructor(private readonly db: DbService) {}

  /** Every organisation visible to this principal. */
  async visibleOrganisations(principal: Principal): Promise<string[] | 'ALL'> {
    switch (principal.role) {
      case 'PLATFORM_ADMIN':
      case 'OMBUDSMAN':
        // The ombudsman must reach across employers to resolve a grievance
        // independently. Every such access is audit-logged with its purpose.
        return 'ALL';

      case 'EMPLOYER_ADMIN':
      case 'COMPLIANCE_MANAGER':
      case 'CONTRACTOR_ADMIN':
      case 'SUPERVISOR':
      case 'FIELD_AGENT': {
        if (!principal.organisationId) return [];
        const rows = await this.db.query<{ id: string }>(
          `SELECT id FROM organisation_subtree($1)`,
          [principal.organisationId],
        );
        return rows.map((r) => r.id);
      }

      case 'WORKER':
        return [];

      // A state officer reads by geography, never by employer. Returning the
      // empty set makes sqlFilter emit FALSE, so any organisation-scoped query
      // reached with a jurisdiction token returns nothing rather than
      // everything. The jurisdiction axis is separate and explicit below.
      case 'STATE_LABOUR_DESTINATION':
      case 'STATE_LABOUR_SOURCE':
        return [];

      default:
        return [];
    }
  }

  /**
   * Build a scoping predicate for a query over a table with an organisation
   * column.
   *
   * @param orgColumn qualified column, e.g. `d.contractor_id`
   * @param nextParamIndex 1-based index of the next free bind parameter
   */
  async sqlFilter(
    principal: Principal,
    orgColumn: string,
    nextParamIndex: number,
  ): Promise<ScopeFilter> {
    const visible = await this.visibleOrganisations(principal);

    if (visible === 'ALL') {
      return { sql: 'TRUE', params: [] };
    }
    if (visible.length === 0) {
      // Fail closed. An unscoped principal sees nothing, never everything.
      return { sql: 'FALSE', params: [] };
    }
    return {
      sql: `${orgColumn} = ANY($${nextParamIndex}::uuid[])`,
      params: [visible],
    };
  }

  /** Assert this principal may act on a specific worker. */
  async assertCanAccessWorker(principal: Principal, workerId: string): Promise<void> {
    if (principal.role === 'PLATFORM_ADMIN' || principal.role === 'OMBUDSMAN') return;

    // A worker may always reach their own record — and nothing else.
    if (principal.role === 'WORKER') {
      if (principal.workerId !== workerId) throw this.forbidden();
      return;
    }

    const visible = await this.visibleOrganisations(principal);
    if (visible === 'ALL') return;
    if (visible.length === 0) throw this.forbidden();

    const row = await this.db.queryOne<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM deployment d
          WHERE d.worker_id = $1
            AND (d.contractor_id = ANY($2::uuid[])
                 OR d.site_id IN (SELECT id FROM site WHERE employer_id = ANY($2::uuid[])))
       ) AS ok`,
      [workerId, visible],
    );
    if (!row?.ok) throw this.forbidden();
  }

  /** Assert this principal may act on a site. */
  async assertCanAccessSite(principal: Principal, siteId: string): Promise<void> {
    if (principal.role === 'PLATFORM_ADMIN' || principal.role === 'OMBUDSMAN') return;
    if (principal.role === 'WORKER') throw this.forbidden();

    const visible = await this.visibleOrganisations(principal);
    if (visible === 'ALL') return;
    if (visible.length === 0) throw this.forbidden();

    // A contractor reaches a site through their ENGAGEMENT on it — the gang
    // the principal employer created for them — not through having workers
    // there already. Requiring an existing deployment would be circular: they
    // could never create the first one.
    const row = await this.db.queryOne<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM site s
          WHERE s.id = $1
            AND (s.employer_id = ANY($2::uuid[])
                 OR EXISTS (SELECT 1 FROM gang g
                             WHERE g.site_id = s.id
                               AND g.contractor_id = ANY($2::uuid[])
                               AND g.is_active)
                 OR EXISTS (SELECT 1 FROM deployment d
                             WHERE d.site_id = s.id
                               AND d.contractor_id = ANY($2::uuid[])))
       ) AS ok`,
      [siteId, visible],
    );
    if (!row?.ok) throw this.forbidden();
  }

  /** Assert this principal may act on a deployment. */
  async assertCanAccessDeployment(
    principal: Principal,
    deploymentId: string,
  ): Promise<void> {
    if (principal.role === 'PLATFORM_ADMIN' || principal.role === 'OMBUDSMAN') return;

    const visible = await this.visibleOrganisations(principal);
    if (visible === 'ALL') return;

    if (principal.role === 'WORKER') {
      const own = await this.db.queryOne<{ ok: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM deployment
                         WHERE id = $1 AND worker_id = $2) AS ok`,
        [deploymentId, principal.workerId],
      );
      if (!own?.ok) throw this.forbidden();
      return;
    }

    if (visible.length === 0) throw this.forbidden();

    const row = await this.db.queryOne<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM deployment d
           JOIN site s ON s.id = d.site_id
          WHERE d.id = $1
            AND (d.contractor_id = ANY($2::uuid[]) OR s.employer_id = ANY($2::uuid[]))
       ) AS ok`,
      [deploymentId, visible],
    );
    if (!row?.ok) throw this.forbidden();
  }

  /**
   * Assert this principal may act on a ledger group.
   *
   * Reversal MOVES MONEY. Without this, a compliance manager at one employer
   * could reverse another employer's wage entries.
   */
  async assertCanAccessLedgerGroup(
    principal: Principal,
    groupId: string,
  ): Promise<void> {
    if (principal.role === 'PLATFORM_ADMIN') return;
    if (principal.role === 'WORKER') throw this.forbidden();

    const visible = await this.visibleOrganisations(principal);
    if (visible === 'ALL') return;
    if (visible.length === 0) throw this.forbidden();

    const row = await this.db.queryOne<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM ledger_entry
          WHERE entry_group_id = $1
            AND employer_id = ANY($2::uuid[])
       ) AS ok`,
      [groupId, visible],
    );
    if (!row?.ok) throw this.forbidden();
  }

  /** Assert this principal may act on an attendance event. */
  async assertCanAccessAttendance(
    principal: Principal,
    eventId: string,
    workDate: string,
  ): Promise<void> {
    if (principal.role === 'PLATFORM_ADMIN' || principal.role === 'OMBUDSMAN') return;

    if (principal.role === 'WORKER') {
      const own = await this.db.queryOne<{ ok: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM attendance_event
                         WHERE id = $1 AND work_date = $2::date AND worker_id = $3) AS ok`,
        [eventId, workDate, principal.workerId],
      );
      if (!own?.ok) throw this.forbidden();
      return;
    }

    const visible = await this.visibleOrganisations(principal);
    if (visible === 'ALL') return;
    if (visible.length === 0) throw this.forbidden();

    const row = await this.db.queryOne<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM attendance_event a
           JOIN deployment d ON d.id = a.deployment_id
           JOIN site s ON s.id = a.site_id
          WHERE a.id = $1 AND a.work_date = $2::date
            AND (d.contractor_id = ANY($3::uuid[]) OR s.employer_id = ANY($3::uuid[]))
       ) AS ok`,
      [eventId, workDate, visible],
    );
    if (!row?.ok) throw this.forbidden();
  }

  /**
   * Of the given deployment ids, return the subset this principal may write to.
   *
   * One query for a whole batch. The caller rejects the remainder per-item so
   * a 500-event offline sync is not lost because one id was stale or forged.
   */
  async filterAccessibleDeployments(
    principal: Principal,
    deploymentIds: string[],
  ): Promise<Set<string>> {
    const unique = [...new Set(deploymentIds)];
    if (unique.length === 0) return new Set();

    if (principal.role === 'PLATFORM_ADMIN' || principal.role === 'OMBUDSMAN') {
      return new Set(unique);
    }
    if (principal.role === 'WORKER') {
      const rows = await this.db.query<{ id: string }>(
        `SELECT id FROM deployment
          WHERE id = ANY($1::uuid[]) AND worker_id = $2`,
        [unique, principal.workerId],
      );
      return new Set(rows.map((r) => r.id));
    }

    const visible = await this.visibleOrganisations(principal);
    if (visible === 'ALL') return new Set(unique);
    if (visible.length === 0) return new Set();

    const rows = await this.db.query<{ id: string }>(
      `SELECT d.id
         FROM deployment d
         JOIN site s ON s.id = d.site_id
        WHERE d.id = ANY($1::uuid[])
          AND (d.contractor_id = ANY($2::uuid[]) OR s.employer_id = ANY($2::uuid[]))`,
      [unique, visible],
    );
    return new Set(rows.map((r) => r.id));
  }


  /* ───────────────────── the jurisdiction axis ─────────────────────── */

  /**
   * The state this principal reads for, or null if it does not read by
   * geography.
   */
  jurisdictionOf(principal: Principal): string | null {
    if (
      principal.role !== 'STATE_LABOUR_DESTINATION' &&
      principal.role !== 'STATE_LABOUR_SOURCE'
    ) {
      return null;
    }
    return principal.jurisdiction ?? null;
  }

  /**
   * Require a usable jurisdiction, or refuse.
   *
   * A jurisdiction role whose state is somehow missing must read nothing at
   * all. The database constraint makes that pairing impossible, and this is
   * the second lock on the same door.
   */
  assertJurisdiction(principal: Principal): string {
    const state = this.jurisdictionOf(principal);
    if (!state) throw this.forbidden();
    return state;
  }

  /**
   * Whether this principal may see an individual worker's record without
   * first recording why.
   *
   * A destination state may: the site is in its territory and inspecting it is
   * its existing statutory remit. A source state may not — it reads aggregates
   * freely and names only against a recorded lawful basis. See
   * docs/adr/0009-state-jurisdictions.md for why the two differ.
   */
  mayReadIndividualsFreely(principal: Principal): boolean {
    return principal.role !== 'STATE_LABOUR_SOURCE';
  }

  private forbidden(): ProblemException {
    // Same message regardless of whether the resource exists — otherwise this
    // becomes an oracle for probing another employer's workforce.
    return new ProblemException(
      'FORBIDDEN', 403,
      'Not permitted',
      'This resource is outside your organisation.',
    );
  }
}
