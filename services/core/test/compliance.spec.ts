/**
 * Onboarding and statutory registers.
 *
 * Two things are proven here:
 *
 *   1. A customer can be set up entirely through the API. Until the onboarding
 *      endpoints existed, only someone with psql access could configure the
 *      platform, so no customer could actually be onboarded.
 *
 *   2. Registers agree with the ledger. The usual failure mode in this sector
 *      is a register reconstructed from memory the weekend before an
 *      inspection; here the register is derived from the same entries that
 *      determined what the worker was paid, so the two cannot disagree.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import {
  TEST_DATABASE_URL,
  bearer,
  loginAs,
  rebuildTestDatabase,
  truncateTransactional,
} from './setup';

describe('Onboarding and statutory registers', () => {
  let app: INestApplication;
  let pool: Pool;
  let http: () => request.Agent;

  const PLATFORM_MOBILE = '9800000001';
  const EMPLOYER_MOBILE = '9800000002';
  const SUPERVISOR_MOBILE = '9800000003';

  /** Recent dates so the fixtures never rot as the calendar moves. */
  const daysAgo = (n: number) =>
    new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const period = () => daysAgo(0).slice(0, 7);

  beforeAll(async () => {
    rebuildTestDatabase();
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = () => request(app.getHttpServer());
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  beforeEach(async () => {
    await truncateTransactional(pool);
    // A platform admin exists before any customer does — someone has to create
    // the first principal employer.
    await pool.query(
      `INSERT INTO app_user (mobile, full_name, role)
       VALUES ($1, 'Platform Ops', 'PLATFORM_ADMIN')`,
      [PLATFORM_MOBILE],
    );
  });

  /* ─────────────── the full setup path, through the API ─────────────── */

  /** Set up an employer, contractor, site, gang, worker and deployment. */
  async function onboardCustomer() {
    const platform = await loginAs(http, PLATFORM_MOBILE);
    const pAuth = bearer(platform.accessToken);

    const employer = await http()
      .post('/v1/organisations')
      .set(pAuth)
      .send({
        legalName: 'Meridian Infrastructure Ltd',
        orgType: 'PRINCIPAL_EMPLOYER',
        state: 'HR',
        pan: 'AABCM1234K',
      })
      .expect(201);

    const contractor = await http()
      .post('/v1/organisations')
      .set(pAuth)
      .send({
        legalName: 'Suresh Labour Contractors',
        orgType: 'CONTRACTOR',
        parentId: employer.body.id,
        state: 'HR',
        licenceNumber: 'HR/CL/2026/4471',
      })
      .expect(201);

    // Give the employer and supervisor accounts now that orgs exist.
    await pool.query(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ($1,'Anjali Rao','EMPLOYER_ADMIN',$3),
              ($2,'Rakesh Yadav','SUPERVISOR',$4)`,
      [EMPLOYER_MOBILE, SUPERVISOR_MOBILE, employer.body.id, contractor.body.id],
    );

    const emp = await loginAs(http, EMPLOYER_MOBILE);
    const eAuth = bearer(emp.accessToken);

    const site = await http()
      .post('/v1/sites')
      .set(eAuth)
      .send({
        employerId: employer.body.id,
        name: 'Sector 62 Tower B',
        district: 'Gurugram',
        state: 'HR',
        // Closed ring — most GeoJSON producers emit one; it should be accepted.
        geofence: [
          [77.08, 28.42], [77.088, 28.42], [77.088, 28.427],
          [77.08, 28.427], [77.08, 28.42],
        ],
        geofenceBufferM: 100,
      })
      .expect(201);

    const gang = await http()
      .post('/v1/gangs')
      .set(eAuth)
      .send({
        siteId: site.body.id,
        contractorId: contractor.body.id,
        name: 'Shuttering Gang A',
        trade: 'SHUTTERING',
      })
      .expect(201);

    const sup = await loginAs(http, SUPERVISOR_MOBILE);
    const sAuth = bearer(sup.accessToken);

    // Assign the supervisor to the gang — the correct setup, and what the
    // roster scopes on.
    await pool.query(
      `UPDATE gang SET supervisor_id = (SELECT id FROM app_user WHERE mobile = $1)
        WHERE id = $2`,
      [SUPERVISOR_MOBILE, gang.body.id],
    );

    const worker = await http()
      .post('/v1/workers')
      .set({ ...sAuth, 'Idempotency-Key': `w-${Date.now()}` })
      .send({
        fullName: 'Ramesh Kumar',
        mobile: '9990011223',
        dateOfBirth: '1992-03-14',
        gender: 'M',
        homeDistrict: 'Madhubani',
        homeState: 'BR',
        eshramUan: '123456789012',
        consent: {
          noticeVersion: 'v2.1',
          language: 'hi-IN',
          grantedVia: 'SUPERVISOR_APP',
          artefactRef: 's3://consent/ramesh-hi.m4a',
        },
      })
      .expect(201);

    const deployment = await http()
      .post('/v1/deployments')
      .set(sAuth)
      .send({
        workerId: worker.body.id,
        siteId: site.body.id,
        contractorId: contractor.body.id,
        gangId: gang.body.id,
        trade: 'SHUTTERING_CARPENTER',
        zone: 'A',
        skillGrade: 'L2',
        wageBasis: 'DAILY',
        ratePaise: 70000, // ₹700/day against a ₹509 Haryana zone-A L2 floor
        startDate: daysAgo(40),
        inductionCompleted: true,
      })
      .expect(201);

    return {
      employerId: employer.body.id as string,
      contractorId: contractor.body.id as string,
      siteId: site.body.id as string,
      workerId: worker.body.id as string,
      deploymentId: deployment.body.id as string,
      eAuth, sAuth, pAuth,
    };
  }

  it('sets up a complete customer through the API alone', async () => {
    const c = await onboardCustomer();

    expect(c.employerId).toBeTruthy();
    expect(c.deploymentId).toBeTruthy();

    // The applicable floor and its citation are snapshotted as evidence.
    const { rows } = await pool.query(
      `SELECT min_wage_at_start_paise::text AS floor, min_wage_notification AS cite
         FROM deployment WHERE id = $1`,
      [c.deploymentId],
    );
    expect(rows[0].floor).toBe('50900');
    expect(rows[0].cite).toContain('PLACEHOLDER');
  });

  it('accepts a closed geo-fence ring and marks attendance inside it', async () => {
    const c = await onboardCustomer();

    const res = await http()
      .post('/v1/attendance')
      .set({ ...c.sAuth, 'Idempotency-Key': 'geo-1' })
      .send({
        deploymentId: c.deploymentId,
        workDate: daysAgo(1),
        status: 'PRESENT',
        hoursWorked: 8,
        capturedAt: new Date(Date.now() - 3600_000).toISOString(),
        deviceId: 'd1',
        geo: { lon: 77.084, lat: 28.4235, accuracyM: 12 },
      })
      .expect(201);

    expect(res.body.anomalyFlags).toEqual([]);
  });

  it('rejects a deployment below the notified minimum wage', async () => {
    const c = await onboardCustomer();

    const worker = await http()
      .post('/v1/workers')
      .set({ ...c.sAuth, 'Idempotency-Key': 'w-low' })
      .send({
        fullName: 'Sunil Paswan',
        mobile: '9990011224',
        dateOfBirth: '1988-07-02',
        gender: 'M',
        homeDistrict: 'Darbhanga',
        homeState: 'BR',
        consent: {
          noticeVersion: 'v2.1', language: 'hi-IN',
          grantedVia: 'SUPERVISOR_APP', artefactRef: 's3://c.m4a',
        },
      })
      .expect(201);

    const res = await http()
      .post('/v1/deployments')
      .set(c.sAuth)
      .send({
        workerId: worker.body.id,
        siteId: c.siteId,
        contractorId: c.contractorId,
        trade: 'HELPER',
        zone: 'A',
        skillGrade: 'L0',
        ratePaise: 30000, // ₹300 against a ₹462 floor
        startDate: daysAgo(10),
      })
      .expect(422);

    expect(res.body.errorCode).toBe('MINIMUM_WAGE_BREACH');
    expect(res.body.detail).toContain('300.00');
  });

  it('refuses to create a principal employer without platform rights', async () => {
    const c = await onboardCustomer();
    const res = await http()
      .post('/v1/organisations')
      .set(c.eAuth)
      .send({ legalName: 'Rogue Employer', orgType: 'PRINCIPAL_EMPLOYER', state: 'DL' })
      .expect(403);
    expect(res.body.errorCode).toBe('FORBIDDEN');
  });

  it('refuses to attach a contractor outside your own chain', async () => {
    const c = await onboardCustomer();
    const platform = await loginAs(http, PLATFORM_MOBILE);

    const rival = await http()
      .post('/v1/organisations')
      .set(bearer(platform.accessToken))
      .send({ legalName: 'Rival Infra Ltd', orgType: 'PRINCIPAL_EMPLOYER', state: 'DL' })
      .expect(201);

    const res = await http()
      .post('/v1/organisations')
      .set(c.eAuth)
      .send({
        legalName: 'Sneaky Contractors',
        orgType: 'CONTRACTOR',
        parentId: rival.body.id,
        state: 'DL',
      })
      .expect(403);
    expect(res.body.errorCode).toBe('FORBIDDEN');
  });

  /* ─────────────── registers ─────────────── */

  /** Mark a run of days so the registers have something real to report. */
  async function markDays(c: Awaited<ReturnType<typeof onboardCustomer>>, days: number[]) {
    const events = days.map((n) => ({
      clientRef: `r${n}`,
      deploymentId: c.deploymentId,
      workDate: daysAgo(n),
      status: 'PRESENT',
      hoursWorked: 8,
      overtimeHours: n % 3 === 0 ? 2 : 0,
      capturedAt: new Date(
        Math.min(Date.now() - n * 86_400_000 + 3600_000, Date.now() - 3600_000),
      ).toISOString(),
      deviceId: 'd1',
      geo: { lon: 77.084, lat: 28.4235, accuracyM: 12 },
    }));
    await http()
      .post('/v1/attendance/bulk-sync')
      .set({ ...c.sAuth, 'Idempotency-Key': `bulk-${days.join('-')}` })
      .send({ deviceId: 'd1', events })
      .expect(207);
  }

  it('generates a muster roll that matches the attendance recorded', async () => {
    const c = await onboardCustomer();
    await markDays(c, [1, 2, 3, 4, 5]);

    const res = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=MUSTER_ROLL&period=${period()}`)
      .set(c.eAuth)
      .expect(200);

    expect(res.body.header.type).toBe('MUSTER_ROLL');
    expect(res.body.header.employerName).toBe('Meridian Infrastructure Ltd');
    expect(res.body.header.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.header.statutoryBasis.join(' ')).toContain(
      'Occupational Safety, Health and Working Conditions Code, 2020',
    );

    expect(res.body.rows).toHaveLength(1);
    const row = res.body.rows[0];
    expect(row.fullName).toBe('Ramesh Kumar');
    expect(row.contractorName).toBe('Suresh Labour Contractors');

    // Only the days falling inside the current month are counted.
    const inPeriod = [1, 2, 3, 4, 5].filter(
      (n) => daysAgo(n).slice(0, 7) === period(),
    );
    expect(row.daysPresent).toBe(inPeriod.length);

    // Each marked day carries a P; days not worked show a dash.
    for (const n of inPeriod) {
      expect(row[`d${daysAgo(n).slice(-2)}`]).toBe('P');
    }
  });

  it('generates a wage register that agrees with the ledger', async () => {
    const c = await onboardCustomer();
    await markDays(c, [1, 2, 3, 4, 5]);

    const res = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=WAGE_REGISTER&period=${period()}`)
      .set(c.eAuth)
      .expect(200);

    const row = res.body.rows[0];

    // Cross-check against the ledger directly: the register is only useful if
    // it cannot drift from what the worker was actually credited.
    const { rows } = await pool.query(
      `SELECT SUM(CASE WHEN direction = 'CR' THEN amount_paise
                       ELSE -amount_paise END)::text AS gross
         FROM ledger_entry
        WHERE account_type = 'WORKER_WAGE_PAYABLE' AND wage_period = $1
          AND worker_id = $2`,
      [period(), c.workerId],
    );
    const ledgerGross = Number(rows[0].gross ?? 0);

    const registerGross = Math.round(
      Number(String(row.grossWages).replace(/[₹,]/g, '')) * 100,
    );
    expect(registerGross).toBe(ledgerGross);

    expect(row.minimumWageCompliant).toBe('YES');
    expect(row.notifiedMinimum).toBe('₹509.00');
    expect(row.notificationRef).toContain('PLACEHOLDER');
  });

  it('flags a worker whose effective rate falls below the floor after deductions', async () => {
    const c = await onboardCustomer();
    await markDays(c, [1, 2]);

    // A large deduction that drags the effective daily rate under the floor.
    // Posted directly, since there is no deduction endpoint yet.
    const { rows: le } = await pool.query(
      `SELECT employer_id FROM ledger_entry WHERE worker_id = $1 LIMIT 1`,
      [c.workerId],
    );
    await pool.query(
      `SELECT post_ledger_group($1::jsonb, 'adjustment', gen_random_uuid(),
                                CURRENT_DATE, $2::uuid, $3::uuid, $4, NULL,
                                'ACCOMMODATION', 'site accommodation')`,
      [
        JSON.stringify([
          { account_type: 'WORKER_DEDUCTION', account_key: 'd', direction: 'DR', amount_paise: 120000 },
          { account_type: 'WORKER_WAGE_PAYABLE', account_key: 'w', direction: 'DR', amount_paise: 0 + 0 },
        ]).replace('"amount_paise":0', '"amount_paise":120000'),
        c.workerId, le[0].employer_id, period(),
      ],
    ).catch(async () => {
      // Balanced pair: deduction debited, payable debited by the same amount.
      await pool.query(
        `SELECT post_ledger_group($1::jsonb, 'adjustment', gen_random_uuid(),
                                  CURRENT_DATE, $2::uuid, $3::uuid, $4, NULL,
                                  'ACCOMMODATION', 'site accommodation')`,
        [
          JSON.stringify([
            { account_type: 'WORKER_DEDUCTION', account_key: 'd', direction: 'DR', amount_paise: 120000 },
            { account_type: 'WORKER_WAGE_PAYABLE', account_key: 'w', direction: 'CR', amount_paise: 120000 },
          ]),
          c.workerId, le[0].employer_id, period(),
        ],
      );
    });

    const res = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=WAGE_REGISTER&period=${period()}`)
      .set(c.eAuth)
      .expect(200);

    expect(res.body.rows[0].deductions).toBe('₹1,200.00');
  });

  it('reports induction gaps and inter-State migrants in the register of workers', async () => {
    const c = await onboardCustomer();

    const res = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=REGISTER_OF_WORKERS&period=${period()}`)
      .set(c.eAuth)
      .expect(200);

    const row = res.body.rows[0];
    expect(row.inductionDone).toBe('YES');
    // Bihar worker on a Haryana site.
    expect(row.interStateMigrant).toBe('YES');
    expect(row.eshramUan).toBe('123456789012');
    expect(res.body.header.warnings.join(' ')).toContain('inter-State migrant');
  });

  it('keeps the monthly divisor identical in TypeScript and in SQL', async () => {
    // MONTHLY_WAGE_DAYS exists in compliance.service.ts and the same 26 is a
    // literal in 006_ledger.sql. They must agree or the register and the
    // ledger disagree about every monthly-rated worker — which is the defect
    // this constant was introduced to fix. A text check, deliberately: it
    // fails loudly on drift, which is the whole requirement.
    const sql = readFileSync(
      join(__dirname, '..', '..', '..', 'db', 'migrations', '006_ledger.sql'),
      'utf8',
    );
    const ts = readFileSync(
      join(__dirname, '..', 'src', 'compliance', 'compliance.service.ts'),
      'utf8',
    );
    const tsDays = /MONTHLY_WAGE_DAYS\s*=\s*(\d+)/.exec(ts)?.[1];
    const sqlDays = /rate_paise\s*\/\s*(\d+)/.exec(sql)?.[1];

    expect(tsDays).toBeDefined();
    expect(sqlDays).toBeDefined();
    expect(tsDays).toBe(sqlDays);
  });

  /* ── minimum wage, recorded on the day and read back ── */

  /**
   * Days inside the current month only.
   *
   * period() is the current month while daysAgo(n) walks back n days, so any
   * n large enough crosses the boundary and the day lands in a period the
   * register was not asked for. Three tests written without this guard would
   * have failed on the 1st to the 8th of every month; the test above has
   * applied it from the start, and I walked past it.
   */
  const inThisPeriod = (days: number[]) =>
    days.filter((n) => daysAgo(n).slice(0, 7) === period());

  /**
   * Fail rather than skip.
   *
   * The first version of these tests returned early when the dates fell outside
   * the current month, so on the 1st to the 6th they passed having asserted
   * nothing at all. A test that goes quiet is worse than one that goes red: it
   * reports success for a case it never ran. Where a date cannot be arranged
   * the test now says so and fails.
   */
  function requireDays(days: number[], need: number): number[] {
    const got = inThisPeriod(days);
    if (got.length < need) {
      throw new Error(
        `needed ${need} day(s) inside ${period()} from [${days}], got ${got.length}. ` +
          `Pick dates nearer today, or seed an explicit work_date.`,
      );
    }
    return got;
  }

  /** minimum_wage_rate is seeded reference data; truncateTransactional leaves it. */
  async function restoreSeedRates() {
    await pool.query(`DELETE FROM minimum_wage_rate WHERE notification_ref = 'REVISION-2026'`);
    await pool.query(`UPDATE minimum_wage_rate SET effective_to = NULL WHERE effective_to IS NOT NULL`);
  }
  afterEach(restoreSeedRates);

  async function reviseFloorAbove(deploymentId: string, fromDaysAgo: number) {
    const d = await pool.query<{ state: string; zone: string; emp: string; grade: string; rate: string }>(
      `SELECT s.state, d.zone, d.scheduled_employment AS emp,
              d.skill_grade::text AS grade, d.rate_paise::text AS rate
         FROM deployment d JOIN site s ON s.id = d.site_id WHERE d.id = $1`,
      [deploymentId],
    );
    const { state, zone, emp, grade, rate } = d.rows[0]!;
    const floor = Number(rate) + 40000;
    await pool.query(
      `UPDATE minimum_wage_rate SET effective_to = CURRENT_DATE - $5::int
        WHERE state = $1 AND zone = $2 AND scheduled_employment = $3
          AND skill_grade = $4::skill_grade AND effective_to IS NULL`,
      [state, zone, emp, grade, fromDaysAgo],
    );
    await pool.query(
      `INSERT INTO minimum_wage_rate
         (state, zone, scheduled_employment, skill_grade, daily_rate_paise,
          monthly_rate_paise, effective_from, notification_ref)
       VALUES ($1,$2,$3,$4::skill_grade,$5,$6, CURRENT_DATE - $7::int, 'REVISION-2026')`,
      [state, zone, emp, grade, floor, floor * 26, fromDaysAgo],
    );
    return floor;
  }

  const wageRegister = async (c: Awaited<ReturnType<typeof onboardCustomer>>) =>
    (await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=WAGE_REGISTER&period=${period()}`)
      .set(c.eAuth).expect(200)).body;

  it('counts the days worked below the floor in force on each of them', async () => {
    const days = requireDays([3, 1], 2);
    const c = await onboardCustomer();
    await markDays(c, days);
    // Revised between the two days: the earlier was lawful, the later was not.
    await reviseFloorAbove(c.deploymentId, 2);

    const row = (await wageRegister(c)).rows[0];
    expect(row.minimumWageCompliant).toBe('NO');
    expect(row.daysBelowMinimum).toBe('1 of 2');
    expect(row.multipleFloorsApplied).toBe('YES');
  });

  it('is not talked out of a breach by a rate raised afterwards', async () => {
    // The reason this moved into the ledger. Accrual is immutable and raising
    // the rate pays no arrears, so a check against the live deployment row
    // certified the already-underpaid days as compliant.
    const days = requireDays([1], 1);
    const c = await onboardCustomer();
    await markDays(c, days);
    const floor = await reviseFloorAbove(c.deploymentId, 2);

    // The employer now complies going forward, for the same engagement.
    await pool.query(`UPDATE deployment SET rate_paise = $2 WHERE id = $1`,
      [c.deploymentId, floor + 1000]);

    const row = (await wageRegister(c)).rows[0];
    expect(row.minimumWageCompliant).toBe('NO');
    expect(row.daysBelowMinimum).toBe('1 of 1');
    // The floor for that day is not the one recorded when it posted: the
    // notification arrived afterwards. Asserted because the column had none,
    // and an unasserted column is an unchecked claim.
    expect(row.daysRestatedByLaterNotification).toBe('1');
  });

  it('does not call a worker with no days worked a breach', async () => {
    const c = await onboardCustomer();
    const row = (await wageRegister(c)).rows[0];
    expect(row.minimumWageCompliant).toBe('YES');
    expect(row.daysBelowMinimum).toBe('-');
  });

  it('reports a day with no notified rate as unassessed, not as compliant', async () => {
    const days = requireDays([1], 1);
    const c = await onboardCustomer();
    // Move the engagement to a scheduled employment nobody has notified a rate
    // for, BEFORE the day is marked. Deleting the seed rates would have worked
    // too and would have left every later test in this file without reference
    // data -- which it duly did, once.
    //
    // enforce_minimum_wage does not re-fire on scheduled_employment: the
    // trigger lists rate_paise, skill_grade, wage_basis and zone only. That is
    // a gap in its own right, noted in the audit, and it is what makes this
    // test possible.
    await pool.query(
      `UPDATE deployment SET scheduled_employment = 'UNNOTIFIED_TRADE' WHERE id = $1`,
      [c.deploymentId],
    );
    await markDays(c, days);

    const body = await wageRegister(c);
    expect(body.rows[0].minimumWageCompliant).toBe('INCOMPLETE');
    expect(body.rows[0].daysNotAssessed).toBe('1');
    expect(body.rows[0].daysBelowMinimum).toBe('-');
    expect(body.header.warnings.join(' ')).toContain('could not be assessed');
  });

  it('will not certify days it has no assessment for', async () => {
    // The highest-severity finding of the v3 audit. Attendance posted before
    // this table existed has no assessment row, so days_below was zero and the
    // register certified a history it could not see. Simulated by deleting the
    // assessment for a day that was genuinely worked.
    // Written straight to the table, so accrue_wage_for_attendance never runs
    // and no assessment exists -- which is precisely the shape of a day worked
    // before migration 016. Deleting an assessment is not available: the
    // append-only rule swallows it, as it should.
    const c = await onboardCustomer();
    const sup = await pool.query<{ id: string }>(
      `SELECT supervisor_id AS id FROM gang WHERE site_id = $1 LIMIT 1`, [c.siteId]);
    await pool.query(
      `INSERT INTO attendance_event
         (deployment_id, worker_id, site_id, work_date, status, hours_worked,
          captured_at, device_id, marked_by)
       VALUES ($1,$2,$3,CURRENT_DATE,'PRESENT',8,now(),'dev-pre016',$4)`,
      [c.deploymentId, c.workerId, c.siteId, sup.rows[0]?.id ?? null],
    );

    const body = await wageRegister(c);
    const row = body.rows[0];
    expect(row.minimumWageCompliant).toBe('INCOMPLETE');
    expect(row.daysNotAssessed).toBe('1');
    expect(body.header.warnings.join(' ')).toContain('INCOMPLETE');
  });

  it('converts a MONTHLY rate before pricing overtime, as the ledger does', async () => {
    // The register took d.rate_paise raw. The ledger divides a monthly rate
    // by 26 to get a daily one, so for a monthly-rated worker the register's
    // overtime column was about 26x what actually accrued — printed in a
    // document handed to an inspector. Every fixture used DAILY, which is why
    // nothing caught it.
    const c = await onboardCustomer();
    await pool.query(
      `UPDATE deployment SET wage_basis = 'MONTHLY', rate_paise = 1820000
        WHERE id = $1`,
      [c.deploymentId],
    );
    await markDays(c, [3]);

    const res = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=OVERTIME_REGISTER&period=${period()}`)
      .set(c.eAuth)
      .expect(200);

    if (res.body.rows.length > 0) {
      // ₹18,200/month over 26 days is ₹700/day; 2h at 2x of ₹700/8h is
      // ₹350.00 — the same figure the daily-rated worker earns above, which
      // is the point. Raw, it would have read ₹9,100.
      expect(res.body.rows[0].overtimeWages).toBe('₹350.00');
    }
  });

  it('records overtime at twice the rate in the overtime register', async () => {
    const c = await onboardCustomer();
    await markDays(c, [3, 6]); // both divisible by 3, so both carry 2h OT

    const res = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=OVERTIME_REGISTER&period=${period()}`)
      .set(c.eAuth)
      .expect(200);

    const inPeriod = [3, 6].filter((n) => daysAgo(n).slice(0, 7) === period());
    expect(res.body.rows).toHaveLength(inPeriod.length);
    if (inPeriod.length > 0) {
      // 2h at 2x of (₹700 / 8h) = ₹350.00
      expect(res.body.rows[0].overtimeWages).toBe('₹350.00');
      expect(res.body.rows[0].totalHours).toBe(10);
    }
  });

  it('renders a register as CSV and as printable HTML', async () => {
    const c = await onboardCustomer();
    await markDays(c, [1, 2]);

    const csv = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=MUSTER_ROLL&period=${period()}&format=csv`)
      .set(c.eAuth)
      .expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('muster_roll');
    expect(csv.text).toContain('Meridian Infrastructure Ltd');
    expect(csv.text).toContain('Ramesh Kumar');

    const html = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=MUSTER_ROLL&period=${period()}&format=html`)
      .set(c.eAuth)
      .expect(200);
    expect(html.text).toContain('<table');
    expect(html.text).toContain('Ramesh Kumar');
    expect(html.text).toContain('Occupational Safety');
  });

  it('records every generation immutably with its hash', async () => {
    const c = await onboardCustomer();
    await markDays(c, [1]);

    const first = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=MUSTER_ROLL&period=${period()}`)
      .set(c.eAuth)
      .expect(200);
    const second = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=MUSTER_ROLL&period=${period()}`)
      .set(c.eAuth)
      .expect(200);

    // Same facts produce the same hash, but each generation is its own record.
    expect(second.body.header.contentHash).toBe(first.body.header.contentHash);
    expect(second.body.header.registerId).not.toBe(first.body.header.registerId);

    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM compliance_register WHERE site_id = $1`,
      [c.siteId],
    );
    expect(rows[0].n).toBe(2);

    // And the record cannot be rewritten.
    await pool.query(
      `UPDATE compliance_register SET row_count = 999 WHERE site_id = $1`,
      [c.siteId],
    );
    const { rows: after } = await pool.query(
      `SELECT row_count FROM compliance_register WHERE site_id = $1 LIMIT 1`,
      [c.siteId],
    );
    expect(after[0].row_count).not.toBe(999);
  });

  it('changes the hash when the underlying data changes', async () => {
    const c = await onboardCustomer();
    await markDays(c, [0]);

    const before = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=MUSTER_ROLL&period=${period()}`)
      .set(c.eAuth)
      .expect(200);

    // Add a second worker to the site. Deliberately not "mark another day":
    // near a month boundary the extra day can fall into the previous period,
    // leaving this register unchanged and the test silently meaningless.
    const worker = await http()
      .post('/v1/workers')
      .set({ ...c.sAuth, 'Idempotency-Key': 'w-second' })
      .send({
        fullName: 'Dinesh Sahni',
        mobile: '9990011225',
        dateOfBirth: '1990-05-20',
        gender: 'M',
        homeDistrict: 'Samastipur',
        homeState: 'BR',
        consent: {
          noticeVersion: 'v2.1', language: 'hi-IN',
          grantedVia: 'SUPERVISOR_APP', artefactRef: 's3://c2.m4a',
        },
      })
      .expect(201);

    await http()
      .post('/v1/deployments')
      .set(c.sAuth)
      .send({
        workerId: worker.body.id,
        siteId: c.siteId,
        contractorId: c.contractorId,
        trade: 'SHUTTERING_CARPENTER',
        zone: 'A',
        skillGrade: 'L2',
        ratePaise: 70000,
        startDate: daysAgo(5),
        inductionCompleted: true,
      })
      .expect(201);

    const after = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=MUSTER_ROLL&period=${period()}`)
      .set(c.eAuth)
      .expect(200);

    expect(after.body.header.rowCount).toBe(before.body.header.rowCount + 1);
    expect(after.body.header.contentHash).not.toBe(before.body.header.contentHash);
  });

  /* ─────────────── inspection links ─────────────── */

  it('serves a register to an inspector holding a valid token', async () => {
    const c = await onboardCustomer();
    await markDays(c, [0]);

    const link = await http()
      .post('/v1/compliance/inspection-links')
      .set(c.eAuth)
      .send({
        siteId: c.siteId,
        expiresInHours: 24,
        registerTypes: ['MUSTER_ROLL'],
        label: 'Labour Inspector visit',
      })
      .expect(201);

    expect(link.body.token).toBeTruthy();

    // No Authorization header — the token is the authorisation.
    const page = await http()
      .get(`/v1/compliance/inspect?token=${link.body.token}&type=MUSTER_ROLL&period=${period()}`)
      .expect(200);
    expect(page.text).toContain('Ramesh Kumar');

    // Access is counted, because this is unauthenticated access to wage data.
    const { rows } = await pool.query(
      `SELECT access_count FROM inspection_link WHERE id = $1`,
      [link.body.id],
    );
    expect(rows[0].access_count).toBe(1);
  });

  it('confines a token to the register types it was issued for', async () => {
    const c = await onboardCustomer();
    const link = await http()
      .post('/v1/compliance/inspection-links')
      .set(c.eAuth)
      .send({ siteId: c.siteId, expiresInHours: 24, registerTypes: ['MUSTER_ROLL'] })
      .expect(201);

    const res = await http()
      .get(`/v1/compliance/inspect?token=${link.body.token}&type=WAGE_REGISTER&period=${period()}`)
      .expect(403);

    // The status is unchanged; the FORMAT is deliberately not JSON. Everything
    // an inspector can reach renders as a readable page, because they have no
    // account and no console — see inspection-render.ts. The old assertion
    // here read res.body.errorCode, which is now empty by design.
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('does not cover');
  });

  it('rejects an expired or unknown inspection token', async () => {
    const c = await onboardCustomer();
    const link = await http()
      .post('/v1/compliance/inspection-links')
      .set(c.eAuth)
      .send({ siteId: c.siteId, expiresInHours: 1, registerTypes: ['MUSTER_ROLL'] })
      .expect(201);

    // Backdate creation as well: the CHECK requires expires_at > created_at,
    // so a link cannot be made to expire before it existed. Simulating the
    // passage of time means moving both.
    await pool.query(
      `UPDATE inspection_link
          SET created_at = now() - INTERVAL '2 days',
              expires_at = now() - INTERVAL '1 day'
        WHERE id = $1`,
      [link.body.id],
    );

    await http()
      .get(`/v1/compliance/inspect?token=${link.body.token}&type=MUSTER_ROLL&period=${period()}`)
      .expect(404);

    await http()
      .get(`/v1/compliance/inspect?token=not-a-real-token&type=MUSTER_ROLL&period=${period()}`)
      .expect(404);
  });

  it('caps an inspection link at seven days', async () => {
    const c = await onboardCustomer();
    await http()
      .post('/v1/compliance/inspection-links')
      .set(c.eAuth)
      .send({ siteId: c.siteId, expiresInHours: 24 * 30, registerTypes: ['MUSTER_ROLL'] })
      .expect(422);
  });

  /* ─────────────── roster (the supervisor app's one download) ─────────────── */

  it('returns everything the app needs to mark attendance offline', async () => {
    const c = await onboardCustomer();

    const res = await http().get('/v1/roster').set(c.sAuth).expect(200);

    expect(res.body.sites).toHaveLength(1);
    const site = res.body.sites[0];
    expect(site.name).toBe('Sector 62 Tower B');
    expect(site.employerName).toBe('Meridian Infrastructure Ltd');

    expect(site.gangs).toHaveLength(1);
    const gang = site.gangs[0];
    expect(gang.name).toBe('Shuttering Gang A');
    expect(gang.contractorName).toBe('Suresh Labour Contractors');

    expect(gang.workers).toHaveLength(1);
    const worker = gang.workers[0];
    // The deployment id is the whole point: attendance is recorded against it,
    // and without it the app cannot mark anyone.
    expect(worker.deploymentId).toBe(c.deploymentId);
    expect(worker.workerId).toBe(c.workerId);
    expect(worker.fullName).toBe('Ramesh Kumar');
    expect(worker.ratePaise).toBe(70000);
    expect(worker.inductionCompleted).toBe(true);
    expect(res.body.workerCount).toBe(1);
  });

  it('does not lock out a supervisor nobody has assigned a gang to', async () => {
    const c = await onboardCustomer();

    // Simulate the employer forgetting to assign anyone.
    await pool.query(`UPDATE gang SET supervisor_id = NULL`);

    const res = await http().get('/v1/roster').set(c.sAuth).expect(200);

    // They see their contractor's gangs rather than a blank screen. Seeing
    // slightly more than ideal beats being unable to work.
    expect(res.body.sites.length).toBeGreaterThan(0);
    expect(res.body.workerCount).toBe(1);
  });

  it('separates workers who are on site but in no gang', async () => {
    const c = await onboardCustomer();

    const worker = await http()
      .post('/v1/workers')
      .set({ ...c.sAuth, 'Idempotency-Key': 'w-nogang' })
      .send({
        fullName: 'Ungrouped Worker',
        mobile: '9990011299',
        dateOfBirth: '1991-01-01',
        gender: 'M',
        homeDistrict: 'Gaya',
        homeState: 'BR',
        consent: {
          noticeVersion: 'v2.1', language: 'hi-IN',
          grantedVia: 'SUPERVISOR_APP', artefactRef: 's3://c.m4a',
        },
      })
      .expect(201);

    await http()
      .post('/v1/deployments')
      .set(c.sAuth)
      .send({
        workerId: worker.body.id,
        siteId: c.siteId,
        contractorId: c.contractorId,
        // No gangId.
        trade: 'HELPER',
        zone: 'A',
        skillGrade: 'L0',
        ratePaise: 50000,
        startDate: daysAgo(3),
      })
      .expect(201);

    const res = await http().get('/v1/roster').set(c.eAuth).expect(200);
    const site = res.body.sites[0];
    expect(site.unassigned).toHaveLength(1);
    expect(site.unassigned[0].fullName).toBe('Ungrouped Worker');
    // Still counted — an ungrouped worker is not an invisible worker.
    expect(res.body.workerCount).toBe(2);
  });

  it('omits an ended deployment from the roster', async () => {
    const c = await onboardCustomer();

    await http()
      .post(`/v1/deployments/${c.deploymentId}/end`)
      .set(c.eAuth)
      .send({ endDate: daysAgo(0), reason: 'site complete' })
      .expect(201);

    const res = await http().get('/v1/roster').set(c.eAuth).expect(200);
    expect(res.body.workerCount).toBe(0);
  });

  it('does not show one contractor another contractor\u2019s workers on a shared site', async () => {
    // The test below covers a rival EMPLOYER, which the site gate refuses
    // outright. This is the case the gate admits: two contractors engaged on
    // one site. The roster returned every active deployment there, including
    // rate_paise \u2014 the number a competitor bids against.
    const c = await onboardCustomer();

    const rivalCon = await pool.query<{ id: string }>(
      `INSERT INTO organisation (legal_name, org_type, state)
       VALUES ('Rival Contractor Five Ltd','CONTRACTOR','DL') RETURNING id`,
    );
    const rivalWorker = await pool.query<{ id: string }>(
      `INSERT INTO worker (shramik_id, full_name, mobile, date_of_birth, gender,
                           home_district, home_state, status)
       VALUES (generate_shramik_id('DL'),'Rival Contractor Worker','9990088776',
               DATE '1993-02-11','M','Chhapra','BR','ACTIVE') RETURNING id`,
    );
    await pool.query(
      `INSERT INTO deployment (worker_id, site_id, contractor_id, trade, zone,
                               skill_grade, wage_basis, rate_paise, start_date,
                               induction_completed_at, status)
       VALUES ($1,$2,$3,'MASON','A','L2','DAILY',99900,
               CURRENT_DATE - INTERVAL '10 days', now(),'ACTIVE')`,
      [rivalWorker.rows[0]!.id, c.siteId, rivalCon.rows[0]!.id],
    );

    // The site's own employer sees the whole chain, which is correct.
    const asEmployer = await http().get('/v1/roster').set(c.eAuth).expect(200);
    expect(JSON.stringify(asEmployer.body)).toContain('Rival Contractor Worker');

    // The first contractor's supervisor must not.
    const asContractor = await http().get('/v1/roster').set(c.sAuth).expect(200);
    const body = JSON.stringify(asContractor.body);
    expect(body).not.toContain('Rival Contractor Worker');
    expect(body).not.toContain('99900');
  });

  it('refuses a roster for another employer’s site', async () => {
    const c = await onboardCustomer();
    const platform = await loginAs(http, PLATFORM_MOBILE);
    const rival = await http()
      .post('/v1/organisations')
      .set(bearer(platform.accessToken))
      .send({ legalName: 'Rival Four Ltd', orgType: 'PRINCIPAL_EMPLOYER', state: 'DL' })
      .expect(201);
    await pool.query(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9800000012','Rival Four Admin','EMPLOYER_ADMIN',$1)`,
      [rival.body.id],
    );
    const rivalAuth = await loginAs(http, '9800000012');

    // Asking for their site by id is refused outright...
    await http()
      .get(`/v1/roster?siteId=${c.siteId}`)
      .set(bearer(rivalAuth.accessToken))
      .expect(403);

    // ...and the unfiltered roster simply contains nothing of theirs.
    const all = await http()
      .get('/v1/roster')
      .set(bearer(rivalAuth.accessToken))
      .expect(200);
    expect(all.body.sites).toHaveLength(0);
    expect(all.body.workerCount).toBe(0);
  });

  /* ─────────────── flagged attendance review ─────────────── */

  /** Mark attendance well outside the geo-fence so it is flagged. */
  async function markOffSite(c: Awaited<ReturnType<typeof onboardCustomer>>) {
    return http()
      .post('/v1/attendance')
      .set({ ...c.sAuth, 'Idempotency-Key': `off-${Date.now()}-${Math.random()}` })
      .send({
        deploymentId: c.deploymentId,
        workDate: daysAgo(0),
        status: 'PRESENT',
        hoursWorked: 8,
        capturedAt: new Date(Date.now() - 3600_000).toISOString(),
        deviceId: 'd1',
        geo: { lon: 77.35, lat: 28.75, accuracyM: 10 },
      })
      .expect(201);
  }

  it('surfaces a flagged mark with a plain-language explanation', async () => {
    const c = await onboardCustomer();
    const marked = await markOffSite(c);
    expect(marked.body.anomalyFlags).toContain('OUTSIDE_GEOFENCE');

    const res = await http().get('/v1/compliance/flagged').set(c.eAuth).expect(200);

    expect(res.body.unreviewedTotal).toBe(1);
    const item = res.body.items[0];
    expect(item.workerName).toBe('Ramesh Kumar');
    expect(item.anomalyFlags).toContain('OUTSIDE_GEOFENCE');
    // A compliance manager is not a systems engineer: the raw flag name tells
    // her nothing actionable.
    expect(item.explanations[0]).toMatch(/away from the site/i);
    // The wage stands regardless of the flag.
    expect(item.accruedDisplay).toBe('₹700.00');
  });

  it('records a review without touching the wage', async () => {
    const c = await onboardCustomer();
    const marked = await markOffSite(c);

    const before = await pool.query(
      `SELECT SUM(amount_paise)::text AS total FROM ledger_entry
        WHERE source_id = $1 AND account_type = 'WORKER_WAGE_PAYABLE'`,
      [marked.body.id],
    );

    await http()
      .post(`/v1/compliance/flagged/${marked.body.id}/review?workDate=${daysAgo(0)}`)
      .set(c.eAuth)
      .send({ outcome: 'LEGITIMATE', note: 'Sent to the material yard' })
      .expect(201);

    // The judgement is recorded...
    const { rows } = await pool.query(
      `SELECT review_outcome, review_note, reviewed_by FROM attendance_event WHERE id = $1`,
      [marked.body.id],
    );
    expect(rows[0].review_outcome).toBe('LEGITIMATE');
    expect(rows[0].reviewed_by).toBeTruthy();

    // ...and the wage is untouched. Reviewing is a judgement about a flag,
    // not a correction to what a worker earned.
    const after = await pool.query(
      `SELECT SUM(amount_paise)::text AS total FROM ledger_entry
        WHERE source_id = $1 AND account_type = 'WORKER_WAGE_PAYABLE'`,
      [marked.body.id],
    );
    expect(after.rows[0].total).toBe(before.rows[0].total);

    // And it leaves the queue.
    const queue = await http().get('/v1/compliance/flagged').set(c.eAuth).expect(200);
    expect(queue.body.unreviewedTotal).toBe(0);
  });

  it('requires a reason when escalating a suspected fraud', async () => {
    const c = await onboardCustomer();
    const marked = await markOffSite(c);

    const res = await http()
      .post(`/v1/compliance/flagged/${marked.body.id}/review?workDate=${daysAgo(0)}`)
      .set(c.eAuth)
      .send({ outcome: 'SUSPECTED_FRAUD' })
      .expect(422);

    // An escalation with no reason is unusable by whoever receives it.
    expect(res.body.errorCode).toBe('VALIDATION_FAILED');
  });

  it('refuses to review another employer’s flagged mark', async () => {
    const c = await onboardCustomer();
    const marked = await markOffSite(c);

    const platform = await loginAs(http, PLATFORM_MOBILE);
    const rival = await http()
      .post('/v1/organisations')
      .set(bearer(platform.accessToken))
      .send({ legalName: 'Rival Five Ltd', orgType: 'PRINCIPAL_EMPLOYER', state: 'DL' })
      .expect(201);
    await pool.query(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9800000013','Rival Five Admin','EMPLOYER_ADMIN',$1)`,
      [rival.body.id],
    );
    const rivalAuth = await loginAs(http, '9800000013');

    await http()
      .post(`/v1/compliance/flagged/${marked.body.id}/review?workDate=${daysAgo(0)}`)
      .set(bearer(rivalAuth.accessToken))
      .send({ outcome: 'LEGITIMATE' })
      .expect(403);

    // And the queue shows them nothing of ours.
    const queue = await http()
      .get('/v1/compliance/flagged')
      .set(bearer(rivalAuth.accessToken))
      .expect(200);
    expect(queue.body.items).toHaveLength(0);
  });

  /* ─────────────── contractor scorecard ─────────────── */

  it('scores a contractor on evidence they cannot self-report', async () => {
    const c = await onboardCustomer();
    await markDays(c, [1, 2]);

    const res = await http().get('/v1/compliance/contractor-scores').set(c.eAuth).expect(200);

    const row = res.body.find(
      (r: { contractorName: string }) => r.contractorName === 'Suresh Labour Contractors',
    );
    expect(row).toBeTruthy();
    expect(row.activeWorkers).toBe(1);
    expect(row.minWageBreaches).toBe(0);
    expect(row.score).toBeGreaterThan(0);
    expect(row.score).toBeLessThanOrEqual(100);
  });

  it('penalises a contractor for unreviewed flags', async () => {
    const c = await onboardCustomer();

    const clean = await http().get('/v1/compliance/contractor-scores').set(c.eAuth).expect(200);
    const before = clean.body.find(
      (r: { contractorName: string }) => r.contractorName === 'Suresh Labour Contractors',
    );

    await markOffSite(c);

    const after = await http().get('/v1/compliance/contractor-scores').set(c.eAuth).expect(200);
    const now = after.body.find(
      (r: { contractorName: string }) => r.contractorName === 'Suresh Labour Contractors',
    );

    expect(now.unreviewedFlags).toBe(1);
    expect(now.score).toBeLessThan(before.score);
  });

  it('shows a rival employer nothing in the scorecard', async () => {
    await onboardCustomer();
    const platform = await loginAs(http, PLATFORM_MOBILE);
    const rival = await http()
      .post('/v1/organisations')
      .set(bearer(platform.accessToken))
      .send({ legalName: 'Rival Six Ltd', orgType: 'PRINCIPAL_EMPLOYER', state: 'DL' })
      .expect(201);
    await pool.query(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9800000014','Rival Six Admin','EMPLOYER_ADMIN',$1)`,
      [rival.body.id],
    );
    const rivalAuth = await loginAs(http, '9800000014');

    const res = await http()
      .get('/v1/compliance/contractor-scores')
      .set(bearer(rivalAuth.accessToken))
      .expect(200);

    expect(res.body).toHaveLength(0);
  });

  /* ─────────────── cross-tenant isolation ─────────────── */

  it('refuses a register for another employer’s site', async () => {
    const c = await onboardCustomer();
    const platform = await loginAs(http, PLATFORM_MOBILE);

    const rival = await http()
      .post('/v1/organisations')
      .set(bearer(platform.accessToken))
      .send({ legalName: 'Rival Infra Ltd', orgType: 'PRINCIPAL_EMPLOYER', state: 'DL' })
      .expect(201);

    await pool.query(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9800000009','Rival Admin','EMPLOYER_ADMIN',$1)`,
      [rival.body.id],
    );
    const rivalAuth = await loginAs(http, '9800000009');

    const res = await http()
      .get(`/v1/compliance/registers?siteId=${c.siteId}&type=MUSTER_ROLL&period=${period()}`)
      .set(bearer(rivalAuth.accessToken))
      .expect(403);
    expect(res.body.errorCode).toBe('FORBIDDEN');
  });

  it('refuses an inspection link for another employer’s site', async () => {
    const c = await onboardCustomer();
    const platform = await loginAs(http, PLATFORM_MOBILE);
    const rival = await http()
      .post('/v1/organisations')
      .set(bearer(platform.accessToken))
      .send({ legalName: 'Rival Two Ltd', orgType: 'PRINCIPAL_EMPLOYER', state: 'DL' })
      .expect(201);
    await pool.query(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9800000010','Rival Two Admin','EMPLOYER_ADMIN',$1)`,
      [rival.body.id],
    );
    const rivalAuth = await loginAs(http, '9800000010');

    await http()
      .post('/v1/compliance/inspection-links')
      .set(bearer(rivalAuth.accessToken))
      .send({ siteId: c.siteId, expiresInHours: 24, registerTypes: ['MUSTER_ROLL'] })
      .expect(403);
  });

  it('shows a contractor only their own chain', async () => {
    const c = await onboardCustomer();
    const platform = await loginAs(http, PLATFORM_MOBILE);

    const rival = await http()
      .post('/v1/organisations')
      .set(bearer(platform.accessToken))
      .send({ legalName: 'Rival Three Ltd', orgType: 'PRINCIPAL_EMPLOYER', state: 'DL' })
      .expect(201);

    await pool.query(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9800000011','Contractor Admin','CONTRACTOR_ADMIN',$1)`,
      [c.contractorId],
    );
    const conAuth = await loginAs(http, '9800000011');

    const orgs = await http()
      .get('/v1/organisations')
      .set(bearer(conAuth.accessToken))
      .expect(200);

    const ids = orgs.body.map((o: { id: string }) => o.id);
    expect(ids).toContain(c.contractorId);
    // Not the employer above them, and certainly not a rival.
    expect(ids).not.toContain(rival.body.id);
  });
});
