/**
 * Welfare boards, and the claim nobody can currently prove.
 *
 * Two problems with one cause. A board cannot pay a benefit to a worker it
 * cannot identify, and a family making a death claim has to prove employment
 * against an employer with every reason to forget. Both are answered by a
 * record that already exists.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import {
  Fixtures,
  TEST_DATABASE_URL,
  bearer,
  loginAs,
  rebuildTestDatabase,
  seedFixtures,
  truncateTransactional,
} from './setup';

describe('Welfare and claims', () => {
  let app: INestApplication;
  let pool: Pool;
  let fx: Fixtures;
  let http: () => request.Agent;
  let employerToken: string;
  let supervisorToken: string;
  let rivalToken: string;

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

  const daysAgo = (n: number): string =>
    new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

  const capturedOn = (workDate: string): string =>
    new Date(`${workDate}T07:30:00.000Z`).toISOString();

  beforeEach(async () => {
    await truncateTransactional(pool);
    fx = await seedFixtures(pool);
    ({ accessToken: employerToken } = await loginAs(http, fx.employerAdminMobile));
    ({ accessToken: supervisorToken } = await loginAs(http, fx.supervisorMobile));
    ({ accessToken: rivalToken } = await loginAs(http, fx.rivalSupervisorMobile));
  });

  /** Mark a run of days so there is something to report on. */
  const markDays = async (dates: string[]) => {
    await http()
      .post('/v1/attendance/bulk-sync')
      .set({ Authorization: `Bearer ${supervisorToken}`, 'Idempotency-Key': `k-${dates[0]}` })
      .send({
        deviceId: 'dev-abc-001',
        events: dates.map((d, i) => ({
          deploymentId: fx.deploymentId,
          workDate: d,
          status: 'PRESENT',
          hoursWorked: 8,
          overtimeHours: 0,
          capturedAt: capturedOn(d),
          deviceId: 'dev-abc-001',
          clientRef: `w-${i}-${d}`,
          geo: { lon: 77.084, lat: 28.4235, accuracyM: 12 },
        })),
      })
      .expect(207);
  };

  /* ─────────────────────── beneficiaries (R24) ─────────────────────── */

  describe('beneficiaries', () => {
    const thisPeriod = () => new Date().toISOString().slice(0, 7);

    it('lists who worked, with what a board needs to find them', async () => {
      await markDays([daysAgo(2), daysAgo(1)]);

      const res = await http()
        .get(`/v1/welfare/beneficiaries?siteId=${fx.siteId}&period=${thisPeriod()}`)
        .set(bearer(employerToken))
        .expect(200);

      // Near a month boundary the two days can straddle two periods, so assert
      // on the shape rather than on an exact count of days.
      const worker = res.body.beneficiaries.find(
        (b: { shramikId: string }) => b.shramikId,
      );
      expect(res.body.site.name).toBeTruthy();
      expect(worker.fullName).toBeTruthy();
      expect(worker.homeDistrict).toBeTruthy();
      expect(worker.daysWorked).toBeGreaterThan(0);
    });

    it('never carries an identity number, only the last four', async () => {
      // No Aadhaar number is stored anywhere in this system, so there is none
      // to leak here. The masked digits let a board match a worker without
      // this becoming a second identity database.
      await markDays([daysAgo(1)]);
      const res = await http()
        .get(`/v1/welfare/beneficiaries?siteId=${fx.siteId}&period=${thisPeriod()}`)
        .set(bearer(employerToken))
        .expect(200);

      for (const b of res.body.beneficiaries) {
        expect(Object.keys(b)).not.toContain('aadhaar');
        if (b.identityLastFour) expect(b.identityLastFour.length).toBeLessThanOrEqual(4);
      }
    });

    it('counts who cannot yet be registered, which is the number that matters', async () => {
      await markDays([daysAgo(1)]);
      const res = await http()
        .get(`/v1/welfare/beneficiaries?siteId=${fx.siteId}&period=${thisPeriod()}`)
        .set(bearer(employerToken))
        .expect(200);

      expect(res.body.summary).toHaveProperty('withoutVerifiedIdentity');
      expect(typeof res.body.summary.withoutVerifiedIdentity).toBe('number');
    });

    it('does not pretend to know the cess', async () => {
      // Cess is assessed on construction cost, which this system does not hold.
      // A number invented here would be a number a board is right to distrust.
      await markDays([daysAgo(1)]);
      const res = await http()
        .get(`/v1/welfare/beneficiaries?siteId=${fx.siteId}&period=${thisPeriod()}`)
        .set(bearer(employerToken))
        .expect(200);

      expect(JSON.stringify(res.body)).not.toMatch(/cessPaise|cessAmount/);
      expect(res.body.note).toContain('construction cost');
    });

    it('excludes a worker who did not work that month', async () => {
      const res = await http()
        .get(`/v1/welfare/beneficiaries?siteId=${fx.siteId}&period=2020-01`)
        .set(bearer(employerToken))
        .expect(200);
      expect(res.body.beneficiaries).toHaveLength(0);
    });

    it('does not show one contractor the workers of another on the same site', async () => {
      // The existing test above covers a rival at a DIFFERENT site, which the
      // site gate already refuses. The real exposure is two contractors on one
      // large site: the gate admits both, and the list returned every worker
      // on it with name, date of birth, home district and e-Shram number.
      const rivalW = await pool.query<{ id: string }>(
        `INSERT INTO worker (shramik_id, full_name, mobile, date_of_birth,
                             gender, home_district, home_state, enrolled_by,
                             status)
         VALUES (generate_shramik_id('HR'),'Competitor Worker','9990077881',
                 DATE '1991-04-09','M','Siwan','BR',$1,'ACTIVE')
         RETURNING id`,
        [fx.rivalSupervisorId],
      );
      const rivalD = await pool.query<{ id: string }>(
        `INSERT INTO deployment (worker_id, site_id, contractor_id, trade, zone,
                                 skill_grade, wage_basis, rate_paise,
                                 start_date, induction_completed_at)
         VALUES ($1,$2,$3,'MASON','A','L2','DAILY',71000,
                 CURRENT_DATE - INTERVAL '20 days', now())
         RETURNING id`,
        [rivalW.rows[0]!.id, fx.siteId, fx.rivalContractorId],
      );
      await pool.query(
        `INSERT INTO attendance_event
           (deployment_id, worker_id, site_id, work_date, status, hours_worked,
            captured_at, device_id, marked_by)
         VALUES ($1,$2,$3,CURRENT_DATE - 1,'PRESENT',8,now(),'dev-r-1',$4)`,
        [rivalD.rows[0]!.id, rivalW.rows[0]!.id, fx.siteId, fx.rivalSupervisorId],
      );

      const contractor = await loginAs(http, fx.contractorAdminMobile);
      const res = await http()
        .get(`/v1/welfare/beneficiaries?siteId=${fx.siteId}&period=${thisPeriod()}`)
        .set(bearer(contractor.accessToken))
        .expect(200);

      const names = (res.body.beneficiaries as { fullName: string }[])
        .map((b) => b.fullName);
      expect(names).not.toContain('Competitor Worker');
    });

    it('refuses a rival employer', async () => {
      await http()
        .get(`/v1/welfare/beneficiaries?siteId=${fx.siteId}&period=${thisPeriod()}`)
        .set(bearer(rivalToken))
        .expect(403);
    });

    it('rejects a malformed period rather than guessing', async () => {
      await http()
        .get(`/v1/welfare/beneficiaries?siteId=${fx.siteId}&period=August`)
        .set(bearer(employerToken))
        .expect(422);
    });
  });

  /* ───────────────────────── claim evidence (R25) ───────────────────────── */

  describe('claim evidence', () => {
    it('returns only this worker, and only days in the window', async () => {
      // Guards an operator-precedence trap. The scope predicate is an OR, and
      // embedded unparenthesised as `... AND date AND (employer) OR (gang)` it
      // binds as `(worker AND date AND employer) OR gang` -- which returns
      // every attendance row under the caller's gangs, for any worker and any
      // date. The pack looked right in every existing test because the fixture
      // has one worker.
      const incident = daysAgo(1);
      await markDays([daysAgo(3), incident]);

      // A SECOND worker under the same contractor, with his own marked day.
      // Without him the test proves nothing: the precedence bug leaks rows
      // from the caller's own gangs, and the fixture has only one such worker.
      const other = await pool.query<{ id: string }>(
        `INSERT INTO worker (shramik_id, full_name, mobile, date_of_birth,
                             gender, home_district, home_state, enrolled_by,
                             status)
         VALUES (generate_shramik_id('HR'),'Sita Devi','9990044556',
                 DATE '1994-06-02','F','Darbhanga','BR',$1,'ACTIVE')
         RETURNING id`,
        [fx.supervisorId],
      );
      const otherDep = await pool.query<{ id: string }>(
        `INSERT INTO deployment (worker_id, site_id, contractor_id, gang_id,
                                 trade, zone, skill_grade, wage_basis,
                                 rate_paise, start_date, induction_completed_at)
         VALUES ($1,$2,$3,$4,'MASON','A','L2','DAILY',70000,
                 CURRENT_DATE - INTERVAL '30 days', now())
         RETURNING id`,
        [other.rows[0]!.id, fx.siteId, fx.contractorId, fx.gangId],
      );
      await pool.query(
        `INSERT INTO attendance_event
           (deployment_id, worker_id, site_id, work_date, status, hours_worked,
            captured_at, device_id, marked_by)
         VALUES ($1,$2,$3,CURRENT_DATE - 1,'PRESENT',8, now(),'dev-abc-001',$4)`,
        [otherDep.rows[0]!.id, other.rows[0]!.id, fx.siteId, fx.supervisorId],
      );

      const res = await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=${incident}`)
        .set(bearer(employerToken))
        .expect(200);

      // Exactly the two days marked for THIS worker. Under the precedence bug
      // the pack also carried Sita Devi's day.
      expect(res.body.attendanceWindow).toHaveLength(2);
    });

    it('names the principal employer, which is what the claim turns on', async () => {
      const incident = daysAgo(1);
      await markDays([daysAgo(3), daysAgo(2), incident]);

      const res = await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=${incident}`)
        .set(bearer(employerToken))
        .expect(200);

      expect(res.body.employment.principalEmployer).toBeTruthy();
      expect(res.body.employment.contractorName).toBeTruthy();
      expect(res.body.employment.siteName).toBeTruthy();
    });

    it('shows whether the worker was present on the day itself', async () => {
      const incident = daysAgo(1);
      await markDays([incident]);

      const res = await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=${incident}`)
        .set(bearer(employerToken))
        .expect(200);

      expect(res.body.attendanceOnTheDay.status).toBe('PRESENT');
      expect(res.body.attendanceOnTheDay.hoursWorked).toBe(8);
    });

    it('says the day was not worked rather than staying silent', async () => {
      // Silence reads as "no record". The absence of a mark is itself evidence,
      // and a claim assessor is entitled to see which it is.
      const res = await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=${daysAgo(1)}`)
        .set(bearer(employerToken))
        .expect(200);

      expect(res.body.attendanceOnTheDay).toBeNull();
      expect(res.body.employment).not.toBeNull();
    });

    it('carries the next of kin, which is what a board cannot usually find', async () => {
      const res = await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=${daysAgo(1)}`)
        .set(bearer(employerToken))
        .expect(200);
      expect(res.body.worker).toHaveProperty('nextOfKin');
    });

    it('states what it does NOT prove', async () => {
      // A document that overclaims is one a board is right to distrust.
      const res = await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=${daysAgo(1)}`)
        .set(bearer(employerToken))
        .expect(200);
      expect(res.body.scope).toContain('does not establish what happened');
    });

    it('is hashed, so tampering with a printed copy can be detected', async () => {
      const res = await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=${daysAgo(1)}`)
        .set(bearer(employerToken))
        .expect(200);
      expect(res.body.contentHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('is audit-logged, because it is a read of somebody\'s whole history', async () => {
      await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=${daysAgo(1)}`)
        .set(bearer(employerToken))
        .expect(200);

      const log = await pool.query(
        `SELECT detail FROM audit_log
          WHERE subject_type = 'welfare_claim' AND worker_id = $1`,
        [fx.workerId],
      );
      expect(log.rows).toHaveLength(1);
      expect(log.rows[0].detail.operation).toBe('claim_evidence');
      expect(log.rows[0].detail.contentHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('refuses a rival employer asking about another chain\'s worker', async () => {
      await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=${daysAgo(1)}`)
        .set(bearer(rivalToken))
        .expect(403);
    });

    it('rejects a malformed date rather than guessing', async () => {
      await http()
        .get(`/v1/welfare/claims/${fx.workerId}?incidentDate=yesterday`)
        .set(bearer(employerToken))
        .expect(422);
    });
  });
});
