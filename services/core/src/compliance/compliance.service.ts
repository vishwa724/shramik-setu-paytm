import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import { ScopeService } from '../authz/scope.service';
import { formatRupees, fromDbBigint, type Paise } from '../common/money';
import { str, nstr } from '../common/row';
import type { Principal } from '../auth/token.service';
import { statutoryBasis } from './statutory-basis';
import type { RegisterType } from './compliance.dto';

export interface RegisterHeader {
  registerId: string;
  type: RegisterType;
  siteId: string;
  siteName: string;
  employerName: string;
  district: string;
  state: string;
  period: string;
  statutoryBasis: string[];
  rowCount: number;
  contentHash: string;
  generatedAt: string;
  /** Present when the underlying data is not yet trustworthy. */
  warnings: string[];
}

export interface GeneratedRegister {
  header: RegisterHeader;
  columns: { key: string; label: string }[];
  rows: Record<string, unknown>[];
}

/**
 * Days a monthly wage is spread over, matching the ledger's own conversion in
 * 006_ledger.sql. It lives here so the register and the ledger cannot drift;
 * it belongs in the wage notification data eventually, not in either.
 */
const MONTHLY_WAGE_DAYS = 26;

@Injectable()
export class ComplianceService {
  private readonly log = new Logger(ComplianceService.name);

  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  /**
   * Generate a statutory register for a site and month.
   *
   * Every register is derived from the ledger and the attendance record, so it
   * cannot disagree with what the worker was actually paid. That is the whole
   * point: the usual failure mode is a register reconstructed from memory the
   * weekend before an inspection.
   *
   * Each generation is recorded immutably with a content hash, so a copy
   * produced months later can be proved identical to the one shown on the day.
   */
  async generate(
    type: RegisterType,
    siteId: string,
    period: string,
    principal: Principal,
  ): Promise<GeneratedRegister> {
    await this.scope.assertCanAccessSite(principal, siteId);
    return this.build(type, siteId, period, principal.userId, principal.role);
  }

  /**
   * Build and record a register.
   *
   * `actorId` is null for an inspection-link read: the reader has no account,
   * so the generation is attributed to nobody and the access is instead
   * counted on the link itself.
   */
  private async build(
    type: RegisterType,
    siteId: string,
    period: string,
    actorId: string | null,
    actorRole: string | null,
  ): Promise<GeneratedRegister> {

    const site = await this.db.queryOne<Record<string, unknown>>(
      `SELECT s.id, s.name, s.district, s.state, s.employer_id,
              o.legal_name AS employer_name
         FROM site s JOIN organisation o ON o.id = s.employer_id
        WHERE s.id = $1`,
      [siteId],
    );
    if (!site) throw ProblemException.notFound('Site', siteId);

    const state = str(site, 'state');
    const { columns, rows, warnings } = await this.buildRows(type, siteId, period);
    const basis = statutoryBasis(type, state, period);

    // Hash the DATA, not the presentation. Re-rendering the same facts as CSV
    // or HTML must produce the same hash.
    const canonical = JSON.stringify({ type, siteId, period, state, rows });
    const contentHash = createHash('sha256').update(canonical).digest();

    const saved = await this.db.queryOne<{ id: string; generated_at: string }>(
      `INSERT INTO compliance_register
         (site_id, employer_id, type, period, state, statutory_basis,
          row_count, content_hash, payload, generated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
       RETURNING id, generated_at`,
      [
        siteId, str(site, 'employer_id'), type, period, state, basis,
        rows.length, contentHash, JSON.stringify({ columns, rows }), actorId,
      ],
    );

    await this.db.query(
      `INSERT INTO audit_log
         (actor_id, actor_role, action, subject_type, subject_id, detail)
       VALUES ($1::uuid, $2, 'EXPORT', 'compliance_register', $3::text, $4::jsonb)`,
      [
        actorId, actorRole ?? 'INSPECTION_LINK', saved!.id,
        JSON.stringify({
          type, siteId, period, rowCount: rows.length,
          viaInspectionLink: actorId === null,
        }),
      ],
    );

    return {
      header: {
        registerId: saved!.id,
        type,
        siteId,
        siteName: str(site, 'name'),
        employerName: str(site, 'employer_name'),
        district: str(site, 'district'),
        state,
        period,
        statutoryBasis: basis,
        rowCount: rows.length,
        contentHash: contentHash.toString('hex'),
        generatedAt: saved!.generated_at,
        warnings,
      },
      columns,
      rows,
    };
  }

  private async buildRows(
    type: RegisterType,
    siteId: string,
    period: string,
  ): Promise<{
    columns: { key: string; label: string }[];
    rows: Record<string, unknown>[];
    warnings: string[];
  }> {
    switch (type) {
      case 'MUSTER_ROLL':
        return this.musterRoll(siteId, period);
      case 'WAGE_REGISTER':
        return this.wageRegister(siteId, period);
      case 'DEDUCTION_REGISTER':
        return this.deductionRegister(siteId, period);
      case 'OVERTIME_REGISTER':
        return this.overtimeRegister(siteId, period);
      case 'REGISTER_OF_WORKERS':
        return this.registerOfWorkers(siteId, period);
      case 'ADVANCES_REGISTER':
        return this.advancesRegister(siteId, period);
      default:
        throw ProblemException.validation(`Unsupported register type: ${type}`);
    }
  }

  /* ─────────────────────────── muster roll ─────────────────────────── */

  /**
   * The document an inspector asks for first: one row per worker, one column
   * per day, marked P / A / H / L / — .
   */
  private async musterRoll(siteId: string, period: string) {
    const days = this.daysInPeriod(period);

    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT w.shramik_id, w.full_name, w.mobile, d.trade, d.skill_grade,
              o.legal_name AS contractor_name,
              jsonb_object_agg(
                to_char(a.work_date, 'DD'),
                CASE a.status
                  WHEN 'PRESENT'  THEN 'P'
                  WHEN 'ABSENT'   THEN 'A'
                  WHEN 'HALF_DAY' THEN 'H'
                  WHEN 'LEAVE'    THEN 'L'
                  WHEN 'HOLIDAY'  THEN 'O'
                END
              ) FILTER (WHERE a.id IS NOT NULL) AS marks,
              count(*) FILTER (WHERE a.status = 'PRESENT')::int   AS days_present,
              count(*) FILTER (WHERE a.status = 'HALF_DAY')::int  AS days_half,
              count(*) FILTER (WHERE a.status = 'ABSENT')::int    AS days_absent,
              count(*) FILTER (WHERE a.anomaly_flags <> '{}')::int AS flagged_days
         FROM deployment d
         JOIN worker w        ON w.id = d.worker_id
         JOIN organisation o  ON o.id = d.contractor_id
         LEFT JOIN attendance_event a
                ON a.deployment_id = d.id
               AND a.work_date >= $2::date
               AND a.work_date <  ($2::date + INTERVAL '1 month')
        WHERE d.site_id = $1
          AND d.start_date < ($2::date + INTERVAL '1 month')
          AND (d.end_date IS NULL OR d.end_date >= $2::date)
        GROUP BY w.shramik_id, w.full_name, w.mobile, d.trade, d.skill_grade,
                 o.legal_name
        ORDER BY o.legal_name, w.full_name`,
      [siteId, `${period}-01`],
    );

    const columns = [
      { key: 'shramikId', label: 'Shramik ID' },
      { key: 'fullName', label: 'Name of worker' },
      { key: 'contractorName', label: 'Contractor' },
      { key: 'trade', label: 'Trade' },
      { key: 'skillGrade', label: 'Skill' },
      ...days.map((d) => ({ key: `d${d}`, label: d })),
      { key: 'daysPresent', label: 'Present' },
      { key: 'daysHalf', label: 'Half' },
      { key: 'daysAbsent', label: 'Absent' },
    ];

    const warnings: string[] = [];
    let totalFlagged = 0;

    const shaped = rows.map((r) => {
      const marks = (r['marks'] ?? {}) as Record<string, string>;
      totalFlagged += Number(r['flagged_days'] ?? 0);
      const dayCells: Record<string, string> = {};
      for (const d of days) dayCells[`d${d}`] = marks[d] ?? '—';
      return {
        shramikId: str(r, 'shramik_id'),
        fullName: str(r, 'full_name'),
        contractorName: str(r, 'contractor_name'),
        trade: nstr(r, 'trade') ?? '',
        skillGrade: str(r, 'skill_grade'),
        ...dayCells,
        daysPresent: Number(r['days_present'] ?? 0),
        daysHalf: Number(r['days_half'] ?? 0),
        daysAbsent: Number(r['days_absent'] ?? 0),
      };
    });

    if (totalFlagged > 0) {
      warnings.push(
        `${totalFlagged} attendance entries in this period carry anomaly flags ` +
          `(off-site, late sync or failed liveness) and are pending review. ` +
          `They are included, since a flag never withholds a worker's wage.`,
      );
    }
    return { columns, rows: shaped, warnings };
  }

  /* ─────────────────────────── wage register ─────────────────────────── */

  /** Wages as actually accrued in the ledger — not as separately computed. */
  private async wageRegister(siteId: string, period: string) {
    const rows = await this.db.query<Record<string, unknown>>(
      `WITH accruals AS (
         -- Money earned ON THIS SITE, not everywhere this worker went.
         --
         -- This grouped by worker and filtered only on the period, while the
         -- attendance CTE below correctly bounded itself to the site. A
         -- worker who moved between two sites in one month therefore had his
         -- combined gross printed in BOTH sites' statutory registers: wrong
         -- in a document handed to an inspector, and a disclosure of a rival
         -- contractor's payroll into the bargain.
         --
         -- An accrual names its attendance event, which names the site; a
         -- reversal is attributed to the entry it reverses, so a correction
         -- nets out on the site that earned it.
         SELECT le.worker_id,
                SUM(CASE WHEN le.direction = 'CR' THEN le.amount_paise
                         ELSE -le.amount_paise END) AS gross_paise
           FROM ledger_entry le
           LEFT JOIN ledger_entry orig ON orig.id = le.reverses_id
          WHERE le.account_type = 'WORKER_WAGE_PAYABLE'
            AND le.wage_period = $2
            -- Earned money only. A payout is a DR on the payable account and
            -- means the worker has been SETTLED, not that he earned less; it
            -- was briefly let in here by a fallback and understated gross.
            AND le.source_type IN ('attendance','adjustment','reversal')
            AND (
                  -- Money that came from a day worked belongs to the site
                  -- that day was worked on.
                  EXISTS (SELECT 1 FROM attendance_event a
                           WHERE a.id = COALESCE(orig.source_id, le.source_id)
                             AND COALESCE(orig.source_type, le.source_type) = 'attendance'
                             AND a.site_id = $1)
                  -- A deduction or an adjustment has no attendance behind it,
                  -- so it is attributed to the employer who owns this site.
                  OR (COALESCE(orig.source_type, le.source_type) <> 'attendance'
                      AND le.employer_id = (SELECT employer_id FROM site WHERE id = $1))
                )
          GROUP BY le.worker_id
       ),
       deductions AS (
         -- Same correction. A deduction has no attendance event behind
         -- it, so it is attributed by employer rather than by site.
         SELECT le.worker_id,
                SUM(CASE WHEN le.direction = 'DR' THEN le.amount_paise
                         ELSE -le.amount_paise END) AS deduction_paise
           FROM ledger_entry le
           LEFT JOIN ledger_entry orig ON orig.id = le.reverses_id
          WHERE le.account_type = 'WORKER_DEDUCTION'
            AND le.wage_period = $2
            AND (
                  -- Money that came from a day worked belongs to the site
                  -- that day was worked on.
                  EXISTS (SELECT 1 FROM attendance_event a
                           WHERE a.id = COALESCE(orig.source_id, le.source_id)
                             AND COALESCE(orig.source_type, le.source_type) = 'attendance'
                             AND a.site_id = $1)
                  -- A deduction or an adjustment has no attendance behind it,
                  -- so it is attributed to the employer who owns this site.
                  OR (COALESCE(orig.source_type, le.source_type) <> 'attendance'
                      AND le.employer_id = (SELECT employer_id FROM site WHERE id = $1))
                )
          GROUP BY le.worker_id
       ),
       /*
        * Minimum wage, read rather than recomputed.
        *
        * wage_day_assessment (015) records, at the moment a day is posted,
        * what it earned before overtime and the floor notified for that
        * work_date. Everything this question needs is true only then:
        * deployment.rate_paise carries no history, so a rate raised later --
        * which pays no arrears, the accrual being immutable -- used to make a
        * check against it certify the earlier underpaid days as compliant.
        *
        * So nothing here is derived from the deployment row. Each day is
        * compared as it was recorded. Overtime is absent because the base is
        * stored separately; deductions are absent because the minimum governs
        * the rate, not what was lawfully withheld from it.
        *
        * A day with no notified rate is counted as unassessed, never as
        * passed: the register says what it could not check.
        *
        * Two halves, deliberately on different footings. What the day EARNED
        * is read from the assessment and is immutable. The FLOOR is looked up
        * now, for that work_date, because a State can gazette a revision with
        * a retrospective effective date after the days were already worked --
        * and when it does, those days were underpaid and the register must say
        * so. The recorded floor is kept beside it as what was known at the
        * time, which is how a divergence becomes visible rather than silent.
        */
       min_wage AS (
         SELECT wda.deployment_id,
                count(*)::int AS days_recorded,
                count(*) FILTER (WHERE nmw.floor_paise IS NOT NULL)::int
                  AS days_assessed,
                count(*) FILTER (
                  WHERE nmw.floor_paise IS NOT NULL
                    AND NOT wda.is_half_day
                    AND wda.daily_rate_paise < nmw.floor_paise
                )::int AS days_below,
                -- A half day is not certifiable from what is recorded. The
                -- rate may be lawful while the day is still short, and where
                -- the employer failed to provide work a full day's wages can
                -- be due -- a fact this table does not hold. Counted apart
                -- rather than quietly passed on the daily rate.
                count(*) FILTER (WHERE wda.is_half_day)::int AS days_half,
                count(DISTINCT nmw.floor_paise)::int AS distinct_floors,
                -- A day assessed against a floor other than the one recorded
                -- when it posted: a notification arrived after the fact.
                -- Symmetric: a floor that has since DISAPPEARED is as much a
                -- change as one that appeared or moved. The earlier filter
                -- required a current floor and so counted only one direction.
                count(*) FILTER (
                  WHERE wda.min_wage_daily_paise IS DISTINCT FROM nmw.floor_paise
                )::int AS days_restated,
                -- Figure and citation out of ONE rate row, so the register can
                -- never print one beside the other's notification.
                (array_agg(nmw.floor_paise ORDER BY wda.work_date DESC)
                   FILTER (WHERE nmw.floor_paise IS NOT NULL))[1] AS floor_paise,
                (array_agg(nmw.notification_ref ORDER BY wda.work_date DESC)
                   FILTER (WHERE nmw.floor_paise IS NOT NULL))[1] AS notification_ref
           FROM wage_day_assessment wda
           LEFT JOIN LATERAL (
             -- Classification from the assessment, never from the live rows:
             -- a grade promotion or a zone correction must not reach back and
             -- change which floor governed a day already worked.
             SELECT r.daily_rate_paise AS floor_paise, r.notification_ref
               FROM minimum_wage_rate r
              WHERE r.state = wda.state
                AND r.zone  = wda.zone
                AND r.scheduled_employment = wda.scheduled_employment
                AND r.skill_grade = wda.skill_grade
                AND r.effective_from <= wda.work_date
                AND (r.effective_to IS NULL OR r.effective_to > wda.work_date)
              ORDER BY r.effective_from DESC
              LIMIT 1
           ) nmw ON TRUE
          WHERE wda.site_id = $1
            AND wda.wage_period = $2
          GROUP BY wda.deployment_id
       ),
       attendance AS (
         SELECT d.worker_id,
                count(*) FILTER (WHERE a.status = 'PRESENT')::numeric
                  + 0.5 * count(*) FILTER (WHERE a.status = 'HALF_DAY')::numeric AS days_worked,
                COALESCE(SUM(a.overtime_hours), 0) AS overtime_hours
           FROM deployment d
           LEFT JOIN attendance_event a
                  ON a.deployment_id = d.id
                 AND a.work_date >= $3::date
                 AND a.work_date <  ($3::date + INTERVAL '1 month')
          WHERE d.site_id = $1
          GROUP BY d.worker_id
       )
       SELECT w.shramik_id, w.full_name, d.trade, d.skill_grade,
              o.legal_name AS contractor_name,
              d.rate_paise::text, d.wage_basis,
              mw.floor_paise::text, mw.notification_ref,
              mw.days_recorded::text, mw.days_assessed::text,
              mw.days_below::text, mw.days_half::text, mw.distinct_floors::text,
              mw.days_restated::text,
              COALESCE(att.days_worked, 0)::text     AS days_worked,
              COALESCE(att.overtime_hours, 0)::text  AS overtime_hours,
              COALESCE(acc.gross_paise, 0)::text     AS gross_paise,
              COALESCE(ded.deduction_paise, 0)::text AS deduction_paise
         FROM deployment d
         JOIN worker w       ON w.id = d.worker_id
         JOIN organisation o ON o.id = d.contractor_id
         LEFT JOIN accruals   acc ON acc.worker_id = d.worker_id
         LEFT JOIN deductions ded ON ded.worker_id = d.worker_id
         LEFT JOIN attendance att ON att.worker_id = d.worker_id
         LEFT JOIN min_wage   mw  ON mw.deployment_id = d.id
        WHERE d.site_id = $1
          AND d.start_date < ($3::date + INTERVAL '1 month')
          AND (d.end_date IS NULL OR d.end_date >= $3::date)
        ORDER BY o.legal_name, w.full_name`,
      [siteId, period, `${period}-01`],
    );

    const warnings: string[] = [];
    let belowFloor = 0;
    let unassessed = 0;

    const shaped = rows.map((r) => {
      const gross = fromDbBigint(nstr(r, 'gross_paise'));
      const ded = fromDbBigint(nstr(r, 'deduction_paise'));
      const net = (gross - ded) as Paise;
      const daysWorked = Number(nstr(r, 'days_worked') ?? 0);
      const floor = fromDbBigint(nstr(r, 'floor_paise'));
      const daysRecorded = Number(nstr(r, 'days_recorded') ?? 0);
      const daysAssessed = Number(nstr(r, 'days_assessed') ?? 0);
      const daysBelow = Number(nstr(r, 'days_below') ?? 0);
      const floorsApplied = Number(nstr(r, 'distinct_floors') ?? 0);
      const daysRestated = Number(nstr(r, 'days_restated') ?? 0);
      const daysHalf = Number(nstr(r, 'days_half') ?? 0);
      const daysUnassessed = daysRecorded - daysAssessed;

      /*
       * Three states, because there are three.
       *
       * daysBelow === 0 was certifying two quite different things as YES: a
       * history fully checked and found lawful, and a history that could not
       * be checked at all. A day with no notified rate, a half day whose
       * entitlement is not recorded, and -- worst -- a day worked before this
       * table existed and therefore absent from it entirely, all produced zero
       * breaches and so a clean bill.
       *
       * A register that cannot see the days must not certify them.
       */
      const missing = daysWorked - daysRecorded;      // worked, never assessed
      const unknownDays = Math.max(0, missing) + daysUnassessed + daysHalf;
      const verdict =
        daysBelow > 0 ? 'NO'
        : unknownDays > 0 ? 'INCOMPLETE'
        : 'YES';

      const compliant = verdict === 'YES';
      if (verdict === 'NO') belowFloor += 1;
      if (unknownDays > 0) unassessed += unknownDays;

      // Still reported, no longer the test. The minimum governs the rate;
      // whether a deduction was lawful is a separate question with its own cap.
      const effectiveDaily = daysWorked > 0 ? Math.round(net / daysWorked) : 0;

      return {
        shramikId: str(r, 'shramik_id'),
        fullName: str(r, 'full_name'),
        contractorName: str(r, 'contractor_name'),
        trade: nstr(r, 'trade') ?? '',
        skillGrade: str(r, 'skill_grade'),
        wageBasis: str(r, 'wage_basis'),
        rate: formatRupees(fromDbBigint(nstr(r, 'rate_paise'))),
        daysWorked,
        overtimeHours: Number(nstr(r, 'overtime_hours') ?? 0),
        grossWages: formatRupees(gross),
        deductions: formatRupees(ded),
        netPayable: formatRupees(net),
        effectiveDailyRate: formatRupees(effectiveDaily as Paise),
        notifiedMinimum: floor > 0 ? formatRupees(floor) : 'n/a',
        minimumWageCompliant: verdict,
        // Days, not a mean: an inspector can act on "two days below" in a way
        // he cannot act on a monthly average.
        daysBelowMinimum: daysAssessed > 0 ? `${daysBelow} of ${daysAssessed}` : '-',
        // Days recorded against a context with no notified rate. Neither
        // compliant nor a breach, and never silently counted as either.
        daysNotAssessed: unknownDays > 0 ? String(unknownDays) : '-',
        // The floor moved DURING the period, which a single-floor comparison
        // could not express at all.
        // Named for what it measures: more than one distinct floor across the
        // assessed days. Not proof that a revision was gazetted this month.
        multipleFloorsApplied: floorsApplied > 1 ? 'YES' : 'NO',
        // The notified rate for these dates has changed since the days were
        // posted -- a retrospective gazette. Worth saying, because the figures
        // differ from any register printed before it landed.
        daysRestatedByLaterNotification: daysRestated > 0 ? String(daysRestated) : '-',
        notificationRef: nstr(r, 'notification_ref') ?? '',
      };
    });

    if (unassessed > 0) {
      // Said out loud rather than passed over: a day with no notified rate is
      // a gap in the wage data, and a register that stayed silent about it
      // would read as a clean bill.
      warnings.push(
        `${unassessed} day(s) could not be assessed and are reported as ` +
          `INCOMPLETE, not as compliant. A day is unassessable when no minimum ` +
          `is notified for its state, zone, employment and grade; when it is a ` +
          `half day, whose entitlement is not recorded; or when it was worked ` +
          `before this register began assessing days and has no record to read.`,
      );
    }

    if (belowFloor > 0) {
      // Surfaced prominently rather than buried: this is precisely what an
      // inspection is looking for, and the employer should see it first.
      warnings.push(
        `${belowFloor} engagement(s) accrued below the minimum notified for a ` +
          `day actually worked. Counted per engagement, not per worker: a ` +
          `worker with two engagements here appears twice. Investigate before ` +
          `filing.`,
      );
    }

    return {
      columns: [
        { key: 'shramikId', label: 'Shramik ID' },
        { key: 'fullName', label: 'Name of worker' },
        { key: 'contractorName', label: 'Contractor' },
        { key: 'trade', label: 'Trade' },
        { key: 'skillGrade', label: 'Skill' },
        { key: 'wageBasis', label: 'Basis' },
        { key: 'rate', label: 'Rate' },
        { key: 'daysWorked', label: 'Days worked' },
        { key: 'overtimeHours', label: 'OT hours' },
        { key: 'grossWages', label: 'Gross wages' },
        { key: 'deductions', label: 'Deductions' },
        { key: 'netPayable', label: 'Net payable' },
        { key: 'effectiveDailyRate', label: 'Effective daily' },
        { key: 'notifiedMinimum', label: 'Notified minimum' },
        { key: 'minimumWageCompliant', label: 'Compliant' },
        { key: 'daysBelowMinimum', label: 'Days below floor' },
        { key: 'daysNotAssessed', label: 'Days not assessed' },
        { key: 'multipleFloorsApplied', label: 'More than one floor applied' },
        { key: 'daysRestatedByLaterNotification', label: 'Days restated' },
        { key: 'notificationRef', label: 'Notification' },
      ],
      rows: shaped,
      warnings,
    };
  }

  /* ─────────────────────────── deductions ─────────────────────────── */

  private async deductionRegister(siteId: string, period: string) {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT w.shramik_id, w.full_name, le.reason_code,
              le.effective_date, le.amount_paise::text, le.memo,
              le.direction
         FROM ledger_entry le
         JOIN worker w ON w.id = le.worker_id
        WHERE le.account_type = 'WORKER_DEDUCTION'
          AND le.wage_period = $2
          AND EXISTS (SELECT 1 FROM deployment d
                       WHERE d.worker_id = le.worker_id AND d.site_id = $1)
        ORDER BY w.full_name, le.effective_date`,
      [siteId, period],
    );

    return {
      columns: [
        { key: 'shramikId', label: 'Shramik ID' },
        { key: 'fullName', label: 'Name of worker' },
        { key: 'date', label: 'Date' },
        { key: 'reasonCode', label: 'Reason' },
        { key: 'amount', label: 'Amount' },
        { key: 'note', label: 'Note' },
      ],
      rows: rows.map((r) => ({
        shramikId: str(r, 'shramik_id'),
        fullName: str(r, 'full_name'),
        date: str(r, 'effective_date'),
        // A typed reason is mandatory at the schema level, so this is never
        // an unexplained deduction.
        reasonCode: nstr(r, 'reason_code') ?? 'UNSPECIFIED',
        amount: formatRupees(fromDbBigint(nstr(r, 'amount_paise'))),
        note: nstr(r, 'memo') ?? '',
      })),
      warnings: [],
    };
  }

  /* ─────────────────────────── overtime ─────────────────────────── */

  private async overtimeRegister(siteId: string, period: string) {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT w.shramik_id, w.full_name, a.work_date,
              a.hours_worked::text, a.overtime_hours::text,
              d.rate_paise::text, d.wage_basis::text, o.legal_name AS contractor_name
         FROM attendance_event a
         JOIN deployment d   ON d.id = a.deployment_id
         JOIN worker w       ON w.id = a.worker_id
         JOIN organisation o ON o.id = d.contractor_id
        WHERE a.site_id = $1
          AND a.work_date >= $2::date
          AND a.work_date <  ($2::date + INTERVAL '1 month')
          AND a.overtime_hours > 0
        ORDER BY w.full_name, a.work_date`,
      [siteId, `${period}-01`],
    );

    const warnings: string[] = [];
    let excessive = 0;

    const shaped = rows.map((r) => {
      const ot = Number(nstr(r, 'overtime_hours') ?? 0);
      const normal = Number(nstr(r, 'hours_worked') ?? 0);
      // A MONTHLY rate is not a daily rate.
      //
      // The ledger converts one to the other by dividing by 26
      // (006_ledger.sql). This query did not even SELECT wage_basis and used
      // rate_paise raw, so for every monthly-rated worker the overtime column
      // of the statutory register was about twenty-six times the amount the
      // ledger actually accrued — in a document handed to an inspector. The
      // sibling wageRegister selects wage_basis correctly; it simply was not
      // carried across.
      const rate = fromDbBigint(nstr(r, 'rate_paise'));
      const daily = nstr(r, 'wage_basis') === 'MONTHLY'
        ? Math.trunc(rate / MONTHLY_WAGE_DAYS)
        : rate;
      // Overtime at twice the hourly equivalent of an eight-hour day, as the
      // Code on Wages requires; matches the ledger (migration 020).
      const otPay = Math.round(ot * (daily / 8) * 2) as Paise;
      if (normal + ot > 12) excessive += 1;
      return {
        shramikId: str(r, 'shramik_id'),
        fullName: str(r, 'full_name'),
        contractorName: str(r, 'contractor_name'),
        date: str(r, 'work_date'),
        normalHours: normal,
        overtimeHours: ot,
        totalHours: normal + ot,
        overtimeWages: formatRupees(otPay),
      };
    });

    if (excessive > 0) {
      warnings.push(
        `${excessive} entries record more than 12 total hours in a day. ` +
          `Check the daily hour limits applicable in this state.`,
      );
    }

    return {
      columns: [
        { key: 'shramikId', label: 'Shramik ID' },
        { key: 'fullName', label: 'Name of worker' },
        { key: 'contractorName', label: 'Contractor' },
        { key: 'date', label: 'Date' },
        { key: 'normalHours', label: 'Normal hours' },
        { key: 'overtimeHours', label: 'OT hours' },
        { key: 'totalHours', label: 'Total' },
        { key: 'overtimeWages', label: 'OT wages' },
      ],
      rows: shaped,
      warnings,
    };
  }

  /* ─────────────────────────── register of workers ─────────────────────────── */

  private async registerOfWorkers(siteId: string, period: string) {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT w.shramik_id, w.full_name, w.mobile, w.date_of_birth, w.gender,
              w.home_district, w.home_state, w.eshram_uan,
              d.trade, d.skill_grade, d.start_date, d.end_date,
              d.induction_completed_at, o.legal_name AS contractor_name,
              (w.home_state <> s.state) AS is_interstate_migrant
         FROM deployment d
         JOIN worker w       ON w.id = d.worker_id
         JOIN organisation o ON o.id = d.contractor_id
         JOIN site s         ON s.id = d.site_id
        WHERE d.site_id = $1
          AND d.start_date < ($2::date + INTERVAL '1 month')
          AND (d.end_date IS NULL OR d.end_date >= $2::date)
        ORDER BY o.legal_name, w.full_name`,
      [siteId, `${period}-01`],
    );

    const warnings: string[] = [];
    const noInduction = rows.filter((r) => !r['induction_completed_at']).length;
    const migrants = rows.filter((r) => r['is_interstate_migrant'] === true).length;

    if (noInduction > 0) {
      warnings.push(
        `${noInduction} worker(s) have no recorded induction. This is a statutory ` +
          `requirement and the first document sought after an accident.`,
      );
    }

    return {
      columns: [
        { key: 'shramikId', label: 'Shramik ID' },
        { key: 'fullName', label: 'Name of worker' },
        { key: 'mobile', label: 'Mobile' },
        { key: 'dateOfBirth', label: 'Date of birth' },
        { key: 'gender', label: 'Sex' },
        { key: 'homeDistrict', label: 'Home district' },
        { key: 'homeState', label: 'Home state' },
        { key: 'interStateMigrant', label: 'Inter-State migrant' },
        { key: 'eshramUan', label: 'e-Shram UAN' },
        { key: 'contractorName', label: 'Contractor' },
        { key: 'trade', label: 'Trade' },
        { key: 'skillGrade', label: 'Skill' },
        { key: 'startDate', label: 'Date of engagement' },
        { key: 'endDate', label: 'Date of cessation' },
        { key: 'inductionDone', label: 'Induction' },
      ],
      rows: rows.map((r) => ({
        shramikId: str(r, 'shramik_id'),
        fullName: str(r, 'full_name'),
        mobile: str(r, 'mobile'),
        dateOfBirth: str(r, 'date_of_birth'),
        gender: str(r, 'gender'),
        homeDistrict: str(r, 'home_district'),
        homeState: str(r, 'home_state'),
        interStateMigrant: r['is_interstate_migrant'] ? 'YES' : 'NO',
        eshramUan: nstr(r, 'eshram_uan') ?? '',
        contractorName: str(r, 'contractor_name'),
        trade: nstr(r, 'trade') ?? '',
        skillGrade: str(r, 'skill_grade'),
        startDate: str(r, 'start_date'),
        endDate: nstr(r, 'end_date') ?? '',
        inductionDone: r['induction_completed_at'] ? 'YES' : 'NO',
      })),
      warnings: migrants > 0
        ? [
            ...warnings,
            `${migrants} inter-State migrant worker(s) on this site. ` +
              `Additional obligations apply under the OSH Code.`,
          ]
        : warnings,
    };
  }

  /* ─────────────────────────── advances ─────────────────────────── */

  private async advancesRegister(siteId: string, period: string) {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT w.shramik_id, w.full_name, le.effective_date,
              le.amount_paise::text, le.direction, le.memo
         FROM ledger_entry le
         JOIN worker w ON w.id = le.worker_id
        WHERE le.account_type = 'WORKER_ADVANCE_RECEIVABLE'
          AND le.wage_period = $2
          AND EXISTS (SELECT 1 FROM deployment d
                       WHERE d.worker_id = le.worker_id AND d.site_id = $1)
        ORDER BY w.full_name, le.effective_date`,
      [siteId, period],
    );

    return {
      columns: [
        { key: 'shramikId', label: 'Shramik ID' },
        { key: 'fullName', label: 'Name of worker' },
        { key: 'date', label: 'Date' },
        { key: 'type', label: 'Type' },
        { key: 'amount', label: 'Amount' },
        { key: 'note', label: 'Note' },
      ],
      rows: rows.map((r) => ({
        shramikId: str(r, 'shramik_id'),
        fullName: str(r, 'full_name'),
        date: str(r, 'effective_date'),
        type: str(r, 'direction') === 'DR' ? 'Advance given' : 'Recovered',
        amount: formatRupees(fromDbBigint(nstr(r, 'amount_paise'))),
        note: nstr(r, 'memo') ?? '',
      })),
      warnings: [],
    };
  }

  /* ─────────────────────────── inspection links ─────────────────────────── */

  /**
   * A time-limited, revocable read-only link for an inspector or auditor.
   *
   * The token is shown once at creation and stored only as a hash; access is
   * counted and logged, since this is unauthenticated access to workers'
   * wage data.
   */
  async createInspectionLink(
    siteId: string,
    expiresInHours: number,
    registerTypes: RegisterType[],
    label: string | undefined,
    principal: Principal,
  ) {
    await this.scope.assertCanAccessSite(principal, siteId);

    const token = randomBytes(24).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest();
    const expiresAt = new Date(Date.now() + expiresInHours * 3_600_000);

    const row = await this.db.queryOne<{ id: string; expires_at: string }>(
      `INSERT INTO inspection_link
         (site_id, token_hash, register_types, label, created_by, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, expires_at`,
      [siteId, tokenHash, registerTypes, label ?? null, principal.userId, expiresAt],
    );

    this.log.log(
      `Inspection link for site ${siteId} valid until ${row!.expires_at}` +
        (label ? ` (${label})` : ''),
    );

    return {
      id: row!.id,
      token,
      expiresAt: row!.expires_at,
      registerTypes,
      note: 'This token is shown once and cannot be retrieved again.',
    };
  }

  /** Resolve an inspection token, recording the access. */
  async resolveInspectionToken(token: string, ip?: string) {
    const tokenHash = createHash('sha256').update(token).digest();
    const row = await this.db.queryOne<{
      id: string;
      site_id: string;
      register_types: string[];
      expired: boolean;
      revoked: boolean;
    }>(
      `SELECT id, site_id, register_types::text[] AS register_types,
              (expires_at <= now())     AS expired,
              (revoked_at IS NOT NULL)  AS revoked
         FROM inspection_link WHERE token_hash = $1`,
      [tokenHash],
    );

    if (!row || row.expired || row.revoked) {
      throw new ProblemException(
        'NOT_FOUND', 404,
        'This inspection link is not valid',
        'It may have expired or been revoked. Ask the site for a new one.',
      );
    }

    await this.db.query(
      `UPDATE inspection_link
          SET access_count = access_count + 1,
              last_accessed_at = now(),
              last_accessed_ip = $2::inet
        WHERE id = $1`,
      [row.id, ip ?? null],
    );

    return {
      linkId: row.id,
      siteId: row.site_id,
      registerTypes: row.register_types as RegisterType[],
    };
  }

  /**
   * Generate a register for an inspection link. Bypasses principal scoping,
   * because the token IS the authorisation — but only for its own site and
   * only for the register types it was issued for.
   */
  /**
   * What an inspection link actually opens onto.
   *
   * An inspector is handed a link and nothing else. Before this existed a bare
   * token returned a raw JSON 403 telling them to supply query parameters they
   * had no way of knowing — which, for a government inspector holding a phone
   * at a site gate, is indistinguishable from the system being broken.
   *
   * Periods are offered rather than typed. Asking someone to guess the format
   * of a wage period is how a demo ends with an inspector staring at an error.
   */
  async inspectionIndex(token: string, ip?: string): Promise<{
    siteName: string;
    employerName: string;
    district: string | null;
    state: string;
    label: string | null;
    expiresAt: string;
    registerTypes: RegisterType[];
    periods: string[];
    hasAttendance: boolean;
  }> {
    const link = await this.resolveInspectionToken(token, ip);

    const site = await this.db.queryOne<{
      site_name: string;
      employer_name: string;
      district: string | null;
      state: string;
      label: string | null;
      expires_at: string;
    }>(
      `SELECT s.name AS site_name, o.legal_name AS employer_name,
              s.district, s.state::text AS state, l.label, l.expires_at
         FROM inspection_link l
         JOIN site s ON s.id = l.site_id
         JOIN organisation o ON o.id = s.employer_id
        WHERE l.id = $1`,
      [link.linkId],
    );

    // Only periods that actually have attendance. Offering an empty month
    // invites the inspector to conclude nothing was recorded.
    const periods = await this.db.query<{ period: string }>(
      `SELECT DISTINCT to_char(work_date, 'YYYY-MM') AS period
         FROM attendance_event
        WHERE site_id = $1
        ORDER BY period DESC
        LIMIT 12`,
      [link.siteId],
    );

    // A site with no attendance yet still has workers, a contractor and a
    // register of workers. Offering nothing at all would leave an inspector
    // unable to open anything and unable to tell why — so fall back to the
    // current month. An empty muster roll is a true statement about the site
    // and an inspectable one; a blank page is neither.
    const months = periods.length
      ? periods.map((p) => p.period)
      : [new Date().toISOString().slice(0, 7)];

    return {
      siteName: site?.site_name ?? 'Site',
      employerName: site?.employer_name ?? '',
      district: site?.district ?? null,
      state: site?.state ?? '',
      label: site?.label ?? null,
      expiresAt: site?.expires_at ?? '',
      registerTypes: link.registerTypes,
      periods: months,
      hasAttendance: periods.length > 0,
    };
  }

  async generateForInspection(
    token: string,
    type: RegisterType,
    period: string,
    ip?: string,
  ): Promise<GeneratedRegister> {
    const link = await this.resolveInspectionToken(token, ip);
    if (!link.registerTypes.includes(type)) {
      throw new ProblemException(
        'FORBIDDEN', 403,
        'This link does not cover that register',
        `Permitted: ${link.registerTypes.join(', ')}.`,
      );
    }
    // No synthetic principal. The token already bounds access to one site and
    // a fixed set of register types, and the read is counted on the link, so
    // the generation is recorded with no attributed user.
    return this.build(type, link.siteId, period, null, null);
  }

  private daysInPeriod(period: string): string[] {
    const [y, m] = period.split('-').map(Number);
    const count = new Date(y!, m!, 0).getDate();
    return Array.from({ length: count }, (_, i) => String(i + 1).padStart(2, '0'));
  }
}
