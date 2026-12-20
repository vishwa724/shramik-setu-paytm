import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import type { Principal } from '../auth/token.service';
import { ScopeService } from '../authz/scope.service';

/**
 * Welfare boards, and the claim nobody can currently prove.
 *
 * Two problems, one cause. Building and other construction workers' welfare
 * boards hold very large unspent cess balances and cannot spend them, because
 * a board cannot pay a benefit to a worker it cannot identify. And a family
 * making an accident or death claim has to prove the worker was employed at
 * all — which, without a register, means proving it from memory against an
 * employer with every reason to forget.
 *
 * Both are answered by the same record. Neither creates any new data.
 */
@Injectable()
export class WelfareService {
  private readonly log = new Logger(WelfareService.name);

  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  /**
   * Identifiable beneficiaries for a site and month — SRS R24.
   *
   * Names, home district and days worked. Deliberately NOT identity numbers:
   * a board needs to find and register a worker, and the masked last four
   * digits plus a verified eShram UAN does that without this system becoming
   * a second identity database. No Aadhaar number is stored anywhere to give.
   */
  async beneficiaries(principal: Principal, siteId: string, period: string) {
    await this.scope.assertCanAccessSite(principal, siteId);

    /*
     * Reaching a site is not reading everyone on it.
     *
     * A contractor passes the site gate through their own ENGAGEMENT there,
     * alongside however many rival contractors are working the same site. The
     * beneficiary list returned every worker deployed at the site with name,
     * date of birth, home district, masked identity and e-Shram number — so
     * clearing the gate handed a contractor their competitors' workforce.
     *
     * The principal employer legitimately sees the whole chain on its own
     * site; a contractor sees the workers it deployed.
     */
    const visible = await this.scope.visibleOrganisations(principal);
    let rowScope = 'TRUE';
    const scopeParams: unknown[] = [];
    if (visible !== 'ALL') {
      if (visible.length === 0) return { site: null, beneficiaries: [], counts: {} };
      scopeParams.push(visible);
      rowScope = `(d.contractor_id = ANY($3::uuid[])
                   OR EXISTS (SELECT 1 FROM site s2
                               WHERE s2.id = d.site_id
                                 AND s2.employer_id = ANY($3::uuid[])))`;
    }

    const site = await this.db.queryOne<{
      name: string; district: string; state: string; employer_name: string;
    }>(
      `SELECT s.name, s.district, s.state::text, o.legal_name AS employer_name
         FROM site s JOIN organisation o ON o.id = s.employer_id
        WHERE s.id = $1`,
      [siteId],
    );
    if (!site) throw ProblemException.notFound('Site', siteId);

    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT w.shramik_id, w.full_name, w.date_of_birth::text AS date_of_birth,
              w.gender, w.home_district, w.home_state::text AS home_state,
              w.eshram_uan,
              wi.masked_number AS identity_last_four,
              wi.status::text  AS identity_status,
              con.legal_name AS contractor_name,
              d.trade, d.skill_grade::text AS skill_grade,
              count(a.id) FILTER (WHERE a.status IN ('PRESENT','HALF_DAY'))::int AS days_worked,
              COALESCE(sum(a.hours_worked), 0)::text AS hours_worked,
              COALESCE((
                SELECT sum(CASE WHEN le.direction = 'CR' THEN le.amount_paise
                                ELSE -le.amount_paise END)
                  FROM ledger_entry le
                 WHERE le.worker_id = w.id
                   AND le.account_type = 'WORKER_WAGE_PAYABLE'
                   AND le.wage_period = $2
              ), 0)::text AS earned_paise
         FROM deployment d
         JOIN worker w ON w.id = d.worker_id
         JOIN organisation con ON con.id = d.contractor_id
         LEFT JOIN worker_identity wi
                ON wi.worker_id = w.id AND wi.status = 'VERIFIED'
         LEFT JOIN attendance_event a
                ON a.deployment_id = d.id
               AND to_char(a.work_date, 'YYYY-MM') = $2
        WHERE d.site_id = $1
          AND ${rowScope}
        GROUP BY w.id, wi.masked_number, wi.status, con.legal_name,
                 d.trade, d.skill_grade
        HAVING count(a.id) FILTER (WHERE a.status IN ('PRESENT','HALF_DAY')) > 0
        ORDER BY w.full_name`,
      [siteId, period, ...scopeParams],
    );

    const beneficiaries = rows.map((r) => ({
      shramikId: r['shramik_id'] as string,
      fullName: r['full_name'] as string,
      dateOfBirth: r['date_of_birth'] as string,
      gender: r['gender'] as string,
      homeDistrict: r['home_district'] as string,
      homeState: r['home_state'] as string,
      // The identity anchor the State already holds. Where it is present a
      // board can register the worker without collecting anything new.
      eshramUan: (r['eshram_uan'] as string | null) ?? null,
      identityLastFour: (r['identity_last_four'] as string | null) ?? null,
      identityVerified: r['identity_status'] === 'VERIFIED',
      contractorName: r['contractor_name'] as string,
      trade: r['trade'] as string | null,
      skillGrade: r['skill_grade'] as string | null,
      daysWorked: Number(r['days_worked'] ?? 0),
      hoursWorked: Number(r['hours_worked'] ?? 0),
      earnedPaise: Number(r['earned_paise'] ?? 0),
    }));

    // The number a board actually acts on: who is eligible but cannot yet be
    // registered, because there is no verified identity to register them by.
    const unregisterable = beneficiaries.filter(
      (b) => !b.eshramUan && !b.identityVerified,
    ).length;

    return {
      site: {
        id: siteId,
        name: site.name,
        district: site.district,
        state: site.state,
        employerName: site.employer_name,
      },
      period,
      beneficiaries,
      summary: {
        workerCount: beneficiaries.length,
        totalDaysWorked: beneficiaries.reduce((n, b) => n + b.daysWorked, 0),
        totalEarnedPaise: beneficiaries.reduce((n, b) => n + b.earnedPaise, 0),
        withoutVerifiedIdentity: unregisterable,
      },
      // Stated rather than computed. The cess is a percentage of construction
      // cost, which this system does not hold and must not pretend to.
      note:
        'Beneficiary identification for welfare board registration. Cess liability ' +
        'is assessed on construction cost, which this record does not contain.',
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Evidence for an accident or death claim — SRS R25.
   *
   * What a family actually has to prove: that the worker was employed, by
   * whom, on what site, on that day. Everything here already existed; the only
   * new thing is that it can be produced in one request instead of being
   * reconstructed against an employer with every reason to forget.
   *
   * This asserts employment. It does not assert what happened, and says so.
   */
  async claimEvidence(principal: Principal, workerId: string, incidentDate: string) {
    await this.scope.assertCanAccessWorker(principal, workerId);
    return this.buildClaimEvidence(workerId, incidentDate, principal);
  }

  /**
   * The evidence itself, with no authorisation of its own.
   *
   * Split out so a caller that has ALREADY authorised the read by some other
   * route can use it — a state jurisdiction checks the worker's home state,
   * the worker's consent, and records a lawful basis before it gets here, and
   * would fail the organisation check above because it has no organisation.
   *
   * Every caller must authorise before calling this. There is exactly one that
   * does not go through claimEvidence(), and it is JurisdictionService.lookup.
   */
  /**
   * The territorial or organisational limit on an evidence pack.
   *
   * Each caller passes the index of its own next free bind parameter, the
   * way ScopeService.sqlFilter already does. The first version hard-coded $3
   * and $2 to match the two call sites; it was correct, and it would have
   * broken silently the first time either query gained a parameter.
   *
   *  - PLATFORM_ADMIN / OMBUDSMAN: unrestricted, by design.
   *  - A state officer: sites in their own state. A destination state passing
   *    the lookup gate on one past deployment must not thereby receive the
   *    worker's employment in a different state.
   *  - Anyone else: their own organisation subtree.
   */
  private async evidenceSiteScope(
    principal: Principal,
    attendanceIdx: number,
    ledgerIdx: number,
  ): Promise<'NONE' | { attendanceSql: string; ledgerSql: string; params: unknown[] }> {
    const open = { attendanceSql: 'TRUE', ledgerSql: 'TRUE', params: [] };

    if (principal.role === 'PLATFORM_ADMIN' || principal.role === 'OMBUDSMAN') return open;

    if (principal.jurisdiction) {
      return {
        attendanceSql: `s.state = $${attendanceIdx}`,
        ledgerSql:
          `EXISTS (SELECT 1 FROM site s2
                    WHERE s2.employer_id = le.employer_id
                      AND s2.state = $${ledgerIdx})`,
        params: [principal.jurisdiction],
      };
    }

    const visible = await this.scope.visibleOrganisations(principal);
    if (visible === 'ALL') return open;
    if (visible.length === 0) return 'NONE';

    return {
      attendanceSql:
        `(s.employer_id = ANY($${attendanceIdx}::uuid[])
          OR a.deployment_id IN (SELECT id FROM deployment
                                  WHERE contractor_id = ANY($${attendanceIdx}::uuid[])))`,
      // Not `le.employer_id = ANY(visible)`: the ledger attributes an accrual
      // to the principal employer who owns the site, while a contractor admin
      // or field agent belongs to the contractor's organisation. Matching on
      // the employer column alone showed them an empty wage summary next to a
      // populated attendance window — the same mismatch already corrected in
      // LedgerService.workerBalance.
      ledgerSql:
        `le.employer_id IN (
           SELECT s3.employer_id
             FROM deployment d3
             JOIN site s3 ON s3.id = d3.site_id
            WHERE d3.worker_id = $1
              AND (d3.contractor_id = ANY($${ledgerIdx}::uuid[])
                   OR s3.employer_id = ANY($${ledgerIdx}::uuid[]))
         )`,
      params: [visible],
    };
  }

  async buildClaimEvidence(
    workerId: string,
    incidentDate: string,
    requestedBy: Principal,
  ) {
    const principal = requestedBy;

    /*
     * Who asked decides what the pack may contain.
     *
     * Reaching this function means the caller was authorised to ask about this
     * worker — by organisation, or by a state jurisdiction that recorded a
     * lawful basis first. Neither of those is permission to read the worker's
     * whole life. An employer sees the sites in its own chain; a state officer
     * sees work in its own territory; the ombudsman and a platform admin see
     * everything, which is the role working as intended.
     *
     * Without this the pack returned attendance and wages across every
     * employer the worker has ever had, to whoever cleared the gate.
     */
    // attendance binds (worker, incidentDate, scope) -> $3;
    // the wage summary binds (worker, scope) -> $2.
    const siteScope = await this.evidenceSiteScope(principal, 3, 2);
    if (siteScope === 'NONE') {
      throw new ProblemException('FORBIDDEN', 403, 'Not permitted to read this record');
    }

    const worker = await this.db.queryOne<Record<string, unknown>>(
      `SELECT w.shramik_id, w.full_name, w.date_of_birth::text AS date_of_birth,
              w.gender, w.mobile, w.home_district, w.home_state::text AS home_state,
              w.eshram_uan, w.emergency_name, w.emergency_mobile,
              w.emergency_relationship
         FROM worker w WHERE w.id = $1`,
      [workerId],
    );
    if (!worker) throw ProblemException.notFound('Worker', workerId);

    // The engagement in force on the day. Not the latest one — a claim is
    // about the day it happened.
    const engagement = await this.db.queryOne<Record<string, unknown>>(
      `SELECT d.id, d.trade, d.skill_grade::text AS skill_grade,
              d.rate_paise::text AS rate_paise,
              d.min_wage_at_start_paise::text AS min_wage_at_start_paise,
              d.min_wage_notification,
              d.appointment_letter_ref,
              d.start_date::text AS start_date,
              d.end_date::text AS end_date,
              d.induction_completed_at,
              s.id AS site_id, s.name AS site_name, s.district, s.state::text AS state,
              con.legal_name AS contractor_name, con.licence_number AS contractor_licence,
              emp.legal_name AS employer_name
         FROM deployment d
         JOIN site s ON s.id = d.site_id
         JOIN organisation con ON con.id = d.contractor_id
         JOIN organisation emp ON emp.id = s.employer_id
        WHERE d.worker_id = $1
          AND d.start_date <= $2::date
          AND (d.end_date IS NULL OR d.end_date >= $2::date)
        ORDER BY d.start_date DESC
        LIMIT 1`,
      [workerId, incidentDate],
    );

    // Fourteen days either side. Enough to show a working pattern, and enough
    // to show the day itself was or was not worked.
    const attendance = await this.db.query<Record<string, unknown>>(
      `SELECT a.work_date::text AS work_date, a.status::text AS status,
              a.hours_worked::text AS hours_worked,
              a.worker_confirmed, a.anomaly_flags::text[] AS anomaly_flags,
              s.name AS site_name
         FROM attendance_event a
         JOIN site s ON s.id = a.site_id
        WHERE a.worker_id = $1
          AND a.work_date BETWEEN $2::date - 14 AND $2::date + 14
          AND ${siteScope.attendanceSql}
        ORDER BY a.work_date`,
      [workerId, incidentDate, ...siteScope.params],
    );

    const onTheDay = attendance.find((a) => a['work_date'] === incidentDate);

    const wages = await this.db.query<Record<string, unknown>>(
      `SELECT le.wage_period,
              sum(CASE WHEN le.direction = 'CR' THEN le.amount_paise
                       ELSE -le.amount_paise END)::text AS net_paise
         FROM ledger_entry le
        WHERE le.worker_id = $1
          AND le.account_type = 'WORKER_WAGE_PAYABLE'
          AND ${siteScope.ledgerSql}
        GROUP BY le.wage_period
        ORDER BY le.wage_period DESC
        LIMIT 6`,
      [workerId, ...siteScope.params],
    );

    const body = {
      worker: {
        shramikId: worker['shramik_id'],
        fullName: worker['full_name'],
        dateOfBirth: worker['date_of_birth'],
        gender: worker['gender'],
        homeDistrict: worker['home_district'],
        homeState: worker['home_state'],
        eshramUan: worker['eshram_uan'] ?? null,
        // The people a board has to contact, which is usually the hardest
        // part of paying out a death benefit.
        nextOfKin: worker['emergency_name']
          ? {
              name: worker['emergency_name'],
              mobile: worker['emergency_mobile'],
              relationship: worker['emergency_relationship'],
            }
          : null,
      },
      incidentDate,
      employment: engagement
        ? {
            siteId: engagement['site_id'],
            siteName: engagement['site_name'],
            district: engagement['district'],
            state: engagement['state'],
            contractorName: engagement['contractor_name'],
            contractorLicence: engagement['contractor_licence'] ?? null,
            // The principal employer, who is liable under the Code whatever
            // the contractor says. This is the line the claim turns on.
            principalEmployer: engagement['employer_name'],
            trade: engagement['trade'],
            skillGrade: engagement['skill_grade'],
            agreedRatePaise: Number(engagement['rate_paise'] ?? 0),
            // The floor that applied on the day the engagement began, with its
            // citation. A claim assessor asks what the lawful wage was, and
            // this answers it from the record rather than from today's table.
            minimumWageAtStartPaise: engagement['min_wage_at_start_paise']
              ? Number(engagement['min_wage_at_start_paise'])
              : null,
            minimumWageNotification: engagement['min_wage_notification'] ?? null,
            appointmentLetterRef: engagement['appointment_letter_ref'] ?? null,
            engagedFrom: engagement['start_date'],
            engagedTo: engagement['end_date'] ?? null,
            inductionCompleted: Boolean(engagement['induction_completed_at']),
          }
        : null,
      attendanceOnTheDay: onTheDay
        ? {
            status: onTheDay['status'],
            hoursWorked: Number(onTheDay['hours_worked'] ?? 0),
            workerConfirmed: onTheDay['worker_confirmed'],
            flags: onTheDay['anomaly_flags'] ?? [],
          }
        : null,
      attendanceWindow: attendance.map((a) => ({
        workDate: a['work_date'],
        status: a['status'],
        hoursWorked: Number(a['hours_worked'] ?? 0),
        siteName: a['site_name'],
      })),
      recentWages: wages.map((w) => ({
        wagePeriod: w['wage_period'],
        netPaise: Number(w['net_paise'] ?? 0),
      })),
      // Said plainly, because a document that overclaims is a document a board
      // is right to distrust.
      scope:
        'This record establishes employment, engagement terms and attendance. ' +
        'It does not establish what happened on the incident date, and is not ' +
        'a medical or investigative finding.',
      generatedAt: new Date().toISOString(),
    };

    // Same device the registers use: a claim document that cannot be checked
    // for tampering is worth less to a board than one that can.
    const contentHash = createHash('sha256')
      .update(JSON.stringify(body))
      .digest('hex');

    await this.db.query(
      `INSERT INTO audit_log (action, subject_type, subject_id, worker_id, detail)
       VALUES ('READ', 'welfare_claim', $1::text, $2::uuid, $3::jsonb)`,
      [
        `${workerId}:${incidentDate}`,
        workerId,
        JSON.stringify({
          operation: 'claim_evidence',
          incidentDate,
          contentHash,
          requestedBy: principal.userId,
          role: principal.role,
        }),
      ],
    );
    this.log.log(`Claim evidence produced for worker ${workerId} on ${incidentDate}`);

    return { ...body, contentHash };
  }
}
