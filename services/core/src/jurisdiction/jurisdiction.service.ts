import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import type { Principal } from '../auth/token.service';
import { ScopeService } from '../authz/scope.service';
import { WelfareService } from '../welfare/welfare.service';
import type { LookupDto } from './jurisdiction.dto';

/**
 * What a state government can see.
 *
 * Two shapes, deliberately different — see docs/adr/0009-state-jurisdictions.md.
 *
 *   A DESTINATION state reads work happening on sites in its own territory.
 *   That is its existing statutory remit: it licenses the contractor and
 *   inspects the site already.
 *
 *   A SOURCE state reads its own citizens wherever they are, in AGGREGATE.
 *   Naming one requires a recorded lawful basis, because a state browsing the
 *   wage records of every citizen who left is surveillance of people for being
 *   poor and mobile, while a state answering one family's question is the
 *   protection those citizens are currently denied.
 */
@Injectable()
export class JurisdictionService {
  private readonly log = new Logger(JurisdictionService.name);

  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
    private readonly welfare: WelfareService,
  ) {}

  private isSource(principal: Principal): boolean {
    return principal.role === 'STATE_LABOUR_SOURCE';
  }

  /* ─────────────────────────── the overview ─────────────────────────── */

  /**
   * One screen answering "what does my state have".
   *
   * Aggregate for both roles, so a source state can plan a scheme or answer an
   * assembly question without any individual being identifiable.
   */
  async overview(principal: Principal, from: string, to: string) {
    const state = this.scope.assertJurisdiction(principal);
    const source = this.isSource(principal);

    // The one line that differs: my citizens anywhere, or anyone on my sites.
    const where = source ? 'w.home_state = $1' : 's.state = $1';

    const totals = await this.db.queryOne<Record<string, string>>(
      // Counted over work done IN THE PERIOD, not over every deployment that
      // ever existed. The attendance join is period-filtered; these counts
      // were not, so a one-week window reported historic workers, sites and
      // contractors with zero days in it, beside a daysWorked of nought.
      `SELECT count(DISTINCT w.id)   FILTER (WHERE a.id IS NOT NULL)::text AS workers,
              count(DISTINCT d.site_id) FILTER (WHERE a.id IS NOT NULL)::text AS sites,
              count(DISTINCT d.contractor_id) FILTER (WHERE a.id IS NOT NULL)::text AS contractors,
              count(a.id)::text                                       AS days,
              COALESCE(sum(a.hours_worked), 0)::text                  AS hours
         FROM deployment d
         JOIN worker w ON w.id = d.worker_id
         JOIN site   s ON s.id = d.site_id
         LEFT JOIN attendance_event a
                ON a.deployment_id = d.id
               AND a.work_date BETWEEN $2::date AND $3::date
               AND a.status IN ('PRESENT','HALF_DAY')
        WHERE ${where}`,
      [state, from, to],
    );

    /*
     * Wages, attributed to one place and bounded by the period.
     *
     * This query had three faults and they compounded. It joined `deployment`
     * to the WORKER rather than to the ledger entry, so a worker with three
     * engagements had every entry counted three times. It received only the
     * state parameter, so `from` and `to` were ignored while the response
     * still reported a period. And because the entry was never tied to the
     * site, a destination state collected wages earned anywhere once the
     * worker had a single deployment on its soil.
     *
     * The ledger already carries everything needed to do this properly:
     * `effective_date` bounds the period, and an accrual's `source_id` points
     * at the attendance event, which names the site. A reversal is attributed
     * to whatever it reverses, so a corrected accrual nets out in the same
     * state it was earned in.
     *
     * A source state asks a different question — my citizens, wherever they
     * worked — so it needs no site attribution and no join beyond the worker.
     */
    const wages = await this.db.queryOne<{ paise: string }>(
      source
        ? `SELECT COALESCE(sum(CASE WHEN le.direction = 'CR' THEN le.amount_paise
                                    ELSE -le.amount_paise END), 0)::text AS paise
             FROM ledger_entry le
             JOIN worker w ON w.id = le.worker_id
            WHERE le.account_type = 'WORKER_WAGE_PAYABLE'
              AND le.effective_date BETWEEN $2::date AND $3::date
              AND w.home_state = $1`
        : `SELECT COALESCE(sum(CASE WHEN le.direction = 'CR' THEN le.amount_paise
                                    ELSE -le.amount_paise END), 0)::text AS paise
             FROM ledger_entry le
             LEFT JOIN ledger_entry orig ON orig.id = le.reverses_id
             JOIN attendance_event a
               ON a.id = COALESCE(orig.source_id, le.source_id)
              AND COALESCE(orig.source_type, le.source_type) = 'attendance'
             JOIN site s ON s.id = a.site_id
            WHERE le.account_type = 'WORKER_WAGE_PAYABLE'
              AND le.effective_date BETWEEN $2::date AND $3::date
              AND s.state = $1`,
      [state, from, to],
    );

    return {
      jurisdiction: state,
      role: source ? 'SOURCE' : 'DESTINATION',
      period: { from, to },
      workers: Number(totals?.['workers'] ?? 0),
      sites: Number(totals?.['sites'] ?? 0),
      contractors: Number(totals?.['contractors'] ?? 0),
      daysWorked: Number(totals?.['days'] ?? 0),
      hoursWorked: Number(totals?.['hours'] ?? 0),
      wagesAccruedPaise: Number(wages?.paise ?? 0),
      note: source
        ? 'Citizens of this state, wherever they are working. Aggregate only — '
          + 'naming an individual requires a recorded lawful basis.'
        : 'Work recorded on sites in this state, whoever the employer.',
    };
  }

  /* ─────────────────────────── the corridor ─────────────────────────── */

  /**
   * Where my citizens go, or where my workers come from.
   *
   * The question a source state has never been able to answer: how many of
   * ours are in Maharashtra, in what trade, and are they being paid. And its
   * mirror for a destination state, which is the basis of a bilateral
   * conversation between the two.
   */
  async corridor(principal: Principal, from: string, to: string) {
    const state = this.scope.assertJurisdiction(principal);
    const source = this.isSource(principal);

    // A source state groups by where the work IS; a destination state by where
    // the workers CAME FROM.
    const [where, groupState, groupDistrict] = source
      ? ['w.home_state = $1', 's.state::text', 's.district']
      : ['s.state = $1', 'w.home_state::text', 'w.home_district'];

    const rows = await this.db.query<Record<string, string>>(
      `SELECT ${groupState}    AS other_state,
              ${groupDistrict} AS other_district,
              count(DISTINCT w.id)::text AS workers,
              count(a.id)::text          AS days
         FROM deployment d
         JOIN worker w ON w.id = d.worker_id
         JOIN site   s ON s.id = d.site_id
         LEFT JOIN attendance_event a
                ON a.deployment_id = d.id
               AND a.work_date BETWEEN $2::date AND $3::date
               AND a.status IN ('PRESENT','HALF_DAY')
        WHERE ${where}
        GROUP BY 1, 2
        ORDER BY count(DISTINCT w.id) DESC`,
      [state, from, to],
    );

    return {
      jurisdiction: state,
      direction: source ? 'OUTBOUND' : 'INBOUND',
      period: { from, to },
      legs: rows.map((r) => ({
        state: r['other_state'],
        district: r['other_district'],
        workers: Number(r['workers'] ?? 0),
        daysWorked: Number(r['days'] ?? 0),
      })),
    };
  }

  /* ──────────────────── naming one person, on the record ──────────────────── */

  /**
   * The evidence pack for one worker, with the asking permanently recorded.
   *
   * This is the whole point of a source jurisdiction. A family in Madhubani
   * reports no contact; an officer can answer, in a minute, who employed him
   * and whether he was paid — and the fact that the officer asked, and why, is
   * written down before the record is returned.
   */
  async lookup(principal: Principal, dto: LookupDto) {
    const state = this.scope.assertJurisdiction(principal);

    const worker = await this.db.queryOne<{
      id: string; home_state: string; full_name: string; consented: boolean;
    }>(
      `SELECT w.id, w.home_state::text AS home_state, w.full_name,
              -- There is no 'granted' flag: a live, unrevoked, unexpired row
              -- IS the consent. Expiry counts, or a consent given once would
              -- last for ever.
              EXISTS (SELECT 1 FROM consent_record c
                       WHERE c.worker_id = w.id
                         AND c.purpose = 'HOME_STATE'
                         AND c.revoked_at IS NULL
                         AND (c.expires_at IS NULL OR c.expires_at > now())
                     ) AS consented
         FROM worker w
        WHERE w.shramik_id = $1 OR w.id::text = $1`,
      [dto.worker],
    );
    // Not found and out of jurisdiction return the same thing, so the endpoint
    // cannot be used to test whether a person exists in another state.
    if (!worker) throw ProblemException.notFound('Worker', dto.worker);

    if (this.isSource(principal)) {
      if (worker.home_state !== state) {
        throw ProblemException.notFound('Worker', dto.worker);
      }
      if (!worker.consented) {
        // A refusal that says why. The worker declined this specific sharing,
        // which he is entitled to do without losing anything else.
        throw ProblemException.validation(
          'This worker has not consented to his record being shared with his '
          + 'home state. He can be asked; he cannot be overridden.',
        );
      }
    } else {
      // A destination state may only name someone who has worked in its own
      // territory.
      const onMySites = await this.db.queryOne<{ ok: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM deployment d JOIN site s ON s.id = d.site_id
                         WHERE d.worker_id = $1 AND s.state = $2) AS ok`,
        [worker.id, state],
      );
      if (!onMySites?.ok) throw ProblemException.notFound('Worker', dto.worker);
    }

    // Recorded BEFORE the record is handed over, so an officer cannot read
    // first and justify afterwards.
    await this.db.query(
      `INSERT INTO jurisdiction_lookup
         (officer_id, jurisdiction, worker_id, basis, reason, reference)
       VALUES ($1, $2::state_code, $3, $4::jurisdiction_lookup_basis, $5, $6)`,
      [principal.userId, state, worker.id, dto.basis, dto.reason,
       dto.reference ?? null],
    );
    this.log.log(
      `${state} looked up worker ${worker.id} on basis ${dto.basis}`,
    );

    // buildClaimEvidence, not claimEvidence: the organisation check in the
    // latter would refuse a jurisdiction, which has no organisation. This
    // caller has already done a stricter authorisation of its own — home
    // state, consent, and a recorded basis — above.
    const evidence = await this.welfare.buildClaimEvidence(
      worker.id, dto.asOf, principal,
    );
    return { ...evidence, lookupRecorded: true, jurisdiction: state };
  }

  /** Every individual record this jurisdiction has asked to see. */
  async lookupHistory(principal: Principal, limit: number) {
    const state = this.scope.assertJurisdiction(principal);
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT l.at, l.basis::text AS basis, l.reason, l.reference,
              u.full_name AS officer, w.shramik_id, w.full_name AS worker
         FROM jurisdiction_lookup l
         JOIN app_user u ON u.id = l.officer_id
         JOIN worker   w ON w.id = l.worker_id
        WHERE l.jurisdiction = $1::state_code
        ORDER BY l.at DESC
        LIMIT $2`,
      [state, limit],
    );
    return {
      jurisdiction: state,
      note: 'Every individual record this state has asked to see. Append-only.',
      lookups: rows,
    };
  }
}
