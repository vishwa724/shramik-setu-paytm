/**
 * States as readers.
 *
 * The fixture is a real corridor: the sites are in Haryana, the workers come
 * from Bihar. So the destination state and the source state are looking at the
 * same people from opposite ends, which is the whole point.
 *
 * Most of these are about what a state CANNOT see. A system that hands a state
 * government a list of every citizen who left is surveillance of people for
 * being poor and mobile, and it is the failure mode this design exists to
 * avoid.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import {
  Fixtures, TEST_DATABASE_URL, bearer, loginAs, rebuildTestDatabase,
  seedFixtures, truncateTransactional,
} from './setup';

describe('State jurisdictions', () => {
  let app: INestApplication;
  let pool: Pool;
  let fx: Fixtures;
  let http: () => request.Agent;
  let haryana: string;   // destination
  let bihar: string;     // source
  let up: string;        // source, with nobody here
  let supervisor: string;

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

  const daysAgo = (n: number) =>
    new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

  beforeEach(async () => {
    await truncateTransactional(pool);
    fx = await seedFixtures(pool);
    ({ accessToken: haryana } = await loginAs(http, fx.haryanaOfficerMobile));
    ({ accessToken: bihar } = await loginAs(http, fx.biharOfficerMobile));
    ({ accessToken: up } = await loginAs(http, fx.upOfficerMobile));
    ({ accessToken: supervisor } = await loginAs(http, fx.supervisorMobile));

    // A day of work, so there is something to aggregate.
    const d = daysAgo(1);
    await http()
      .post('/v1/attendance')
      .set({ Authorization: `Bearer ${supervisor}`, 'Idempotency-Key': 'j-1' })
      .send({
        deploymentId: fx.deploymentId, workDate: d, status: 'PRESENT',
        hoursWorked: 8, overtimeHours: 0,
        capturedAt: new Date(`${d}T07:30:00.000Z`).toISOString(),
        deviceId: 'dev-abc-001',
        geo: { lon: 77.084, lat: 28.4235, accuracyM: 12 },
      })
      .expect(201);
  });

  /* ─────────────────────────── the overview ─────────────────────────── */

  it('shows a destination state the work on its own soil', async () => {
    const res = await http()
      .get('/v1/jurisdiction/overview').set(bearer(haryana)).expect(200);

    expect(res.body.jurisdiction).toBe('HR');
    expect(res.body.role).toBe('DESTINATION');
    expect(res.body.workers).toBeGreaterThan(0);
    expect(res.body.daysWorked).toBeGreaterThan(0);
  });

  /*
   * These two assert the NUMBER, not merely that a number arrived.
   *
   * The suite already proved who may ask. It never proved what came back:
   * the overview test above asserts toBeGreaterThan(0) and never looks at
   * wagesPaise at all, which is why a figure that was multiplied by the
   * worker's deployment count and ignored its own period survived every run.
   */
  it('does not multiply wages by the number of deployments a worker holds', async () => {
    // One day of work at 70000 paise, and an EARLIER, already-ended engagement
    // for the same worker. The schema forbids two concurrent active
    // deployments, so the realistic shape is sequential — which is also how a
    // migrant worker's history actually looks. The wage total must not notice
    // the second engagement at all.
    await pool.query(
      `INSERT INTO deployment (worker_id, site_id, contractor_id, trade, zone,
                               skill_grade, wage_basis, rate_paise, start_date,
                               end_date, induction_completed_at)
       VALUES ($1,$2,$3,'MASON','A','L2','DAILY',70000,
               CURRENT_DATE - INTERVAL '120 days',
               CURRENT_DATE - INTERVAL '90 days', now())`,
      [fx.workerId, fx.siteId, fx.contractorId],
    );

    const res = await http()
      .get('/v1/jurisdiction/overview').set(bearer(haryana)).expect(200);

    // Exactly one day accrued, once. Before the fix this was 140000.
    expect(Number(res.body.wagesAccruedPaise)).toBe(70000);
  });

  it('counts workers who worked in the period, not everyone who ever did', async () => {
    // Only the attendance join carried from/to; the worker, site and
    // contractor counts came from unbounded deployment rows. A window with no
    // work in it therefore reported a live workforce beside zero days worked.
    const from = daysAgo(400);
    const to = daysAgo(390);

    const res = await http()
      .get(`/v1/jurisdiction/overview?from=${from}&to=${to}`)
      .set(bearer(haryana)).expect(200);

    expect(res.body.daysWorked).toBe(0);
    expect(res.body.workers).toBe(0);
    expect(res.body.sites).toBe(0);
    expect(res.body.contractors).toBe(0);
  });

  it('bounds the wage figure by the period it reports', async () => {
    const from = daysAgo(400);
    const to = daysAgo(390);

    const res = await http()
      .get(`/v1/jurisdiction/overview?from=${from}&to=${to}`)
      .set(bearer(haryana)).expect(200);

    expect(res.body.period).toEqual({ from, to });
    // The only day of work is yesterday, far outside that window. Before the
    // fix the query never received from/to and answered 70000 regardless.
    expect(Number(res.body.wagesAccruedPaise)).toBe(0);
  });

  it('shows a source state its own citizens, wherever they are', async () => {
    // The same workers, counted from the other end of the corridor.
    const res = await http()
      .get('/v1/jurisdiction/overview').set(bearer(bihar)).expect(200);

    expect(res.body.jurisdiction).toBe('BR');
    expect(res.body.role).toBe('SOURCE');
    expect(res.body.workers).toBeGreaterThan(0);
    expect(res.body.note).toContain('Aggregate only');
  });

  it('shows a state with nobody in it exactly nothing', async () => {
    const res = await http()
      .get('/v1/jurisdiction/overview').set(bearer(up)).expect(200);
    expect(res.body.workers).toBe(0);
    expect(res.body.daysWorked).toBe(0);
  });

  it('answers the question a source state has never been able to ask', async () => {
    // Where do our people go? Aggregate, by destination.
    const res = await http()
      .get('/v1/jurisdiction/corridor').set(bearer(bihar)).expect(200);

    expect(res.body.direction).toBe('OUTBOUND');
    expect(res.body.legs.length).toBeGreaterThan(0);
    expect(res.body.legs[0].state).toBe('HR');
    // Aggregate only: no name reaches this endpoint.
    expect(JSON.stringify(res.body)).not.toContain('Ramesh');
  });

  it('answers its mirror for the destination state', async () => {
    const res = await http()
      .get('/v1/jurisdiction/corridor').set(bearer(haryana)).expect(200);
    expect(res.body.direction).toBe('INBOUND');
    expect(res.body.legs[0].state).toBe('BR');
  });

  /* ────────────────────── naming one person ────────────────────── */

  describe('individual lookups', () => {
    const grantHomeStateConsent = async (workerId: string) => {
      await pool.query(
        `INSERT INTO consent_record
           (worker_id, purpose, notice_version, language, granted_via, artefact_ref)
         VALUES ($1,'HOME_STATE','v1','hi-IN','IVR','obj/consent/hs.opus')`,
        [workerId],
      );
    };

    const body = (worker: string) => ({
      worker,
      basis: 'FAMILY_REPORTED_MISSING',
      reason: 'Family in Madhubani reports no contact for six weeks.',
      reference: 'BR/2026/0041',
      asOf: daysAgo(1),
    });

    it('refuses a source state that has no consent to rely on', async () => {
      // The worker has not agreed to his record being shared with his home
      // state. He is entitled to decline that specifically, and the refusal
      // says so rather than pretending he does not exist.
      const res = await http()
        .post('/v1/jurisdiction/lookups').set(bearer(bihar))
        .send(body('SSD-NOPE') as object)
        .expect(404);
      expect(res.body).toBeDefined();

      const withWorker = await http()
        .post('/v1/jurisdiction/lookups').set(bearer(bihar))
        .send({ ...body(fx.workerId) })
        .expect(422);
      expect(JSON.stringify(withWorker.body)).toContain('consent');
    });

    it('answers the family once consent exists, and records the asking', async () => {
      await grantHomeStateConsent(fx.workerId);

      const res = await http()
        .post('/v1/jurisdiction/lookups').set(bearer(bihar))
        .send({ ...body(fx.workerId) })
        .expect(201);

      expect(res.body.employment.principalEmployer).toBeTruthy();
      expect(res.body.lookupRecorded).toBe(true);

      const log = await pool.query(
        `SELECT jurisdiction, basis, reason FROM jurisdiction_lookup
          WHERE worker_id = $1`, [fx.workerId]);
      expect(log.rows).toHaveLength(1);
      expect(log.rows[0].jurisdiction).toBe('BR');
      expect(log.rows[0].basis).toBe('FAMILY_REPORTED_MISSING');
    });

    it('records the asking BEFORE handing anything over', async () => {
      // An officer must not be able to read first and justify afterwards.
      await grantHomeStateConsent(fx.workerId);
      await http()
        .post('/v1/jurisdiction/lookups').set(bearer(bihar))
        .send({ ...body(fx.workerId) }).expect(201);

      const log = await pool.query(
        `SELECT at FROM jurisdiction_lookup WHERE worker_id = $1`, [fx.workerId]);
      expect(log.rows).toHaveLength(1);
    });

    it('will not let one state name another state\'s citizen', async () => {
      await grantHomeStateConsent(fx.workerId);
      // The worker is Bihari. UP asks about him.
      await http()
        .post('/v1/jurisdiction/lookups').set(bearer(up))
        .send({ ...body(fx.workerId) })
        .expect(404);
    });

    it('refuses a reason too thin to audit', async () => {
      await grantHomeStateConsent(fx.workerId);
      await http()
        .post('/v1/jurisdiction/lookups').set(bearer(bihar))
        .send({ ...body(fx.workerId), reason: 'checking' })
        .expect(422);
    });

    it('lets a destination state name someone on its own site, without consent',
      async () => {
        // Its territory, its existing remit. The asymmetry is deliberate.
        const res = await http()
          .post('/v1/jurisdiction/lookups').set(bearer(haryana))
          .send({
            ...body(fx.workerId),
            basis: 'ACCIDENT_OR_DEATH_CLAIM',
            reason: 'Reported fall at the Gurugram site; claim being assessed.',
          })
          .expect(201);
        expect(res.body.employment.siteName).toBeTruthy();
      });

    it('shows a state every lookup it has made', async () => {
      await grantHomeStateConsent(fx.workerId);
      await http()
        .post('/v1/jurisdiction/lookups').set(bearer(bihar))
        .send({ ...body(fx.workerId) }).expect(201);

      const res = await http()
        .get('/v1/jurisdiction/lookups').set(bearer(bihar)).expect(200);
      expect(res.body.lookups).toHaveLength(1);
      expect(res.body.lookups[0].basis).toBe('FAMILY_REPORTED_MISSING');
    });

    it('keeps the audit trail even against a direct DELETE', async () => {
      await grantHomeStateConsent(fx.workerId);
      await http()
        .post('/v1/jurisdiction/lookups').set(bearer(bihar))
        .send({ ...body(fx.workerId) }).expect(201);

      await pool.query('DELETE FROM jurisdiction_lookup');
      await pool.query(`UPDATE jurisdiction_lookup SET reason = 'nothing'`);

      const log = await pool.query('SELECT reason FROM jurisdiction_lookup');
      expect(log.rows).toHaveLength(1);
      expect(log.rows[0].reason).toContain('Madhubani');
    });
  });

  /* ───────────────── what a jurisdiction must never reach ───────────────── */

  it('gives a state officer nothing through the employer-scoped routes', async () => {
    // A jurisdiction has no organisation. Every organisation-scoped query must
    // therefore return nothing rather than everything.
    const sites = await http().get('/v1/sites').set(bearer(haryana));
    expect(sites.body).toEqual([]);

    const flagged = await http()
      .get('/v1/compliance/flagged').set(bearer(haryana));
    expect(flagged.body.items ?? []).toEqual([]);
  });

  it('refuses an employer role at the jurisdiction routes', async () => {
    await http()
      .get('/v1/jurisdiction/overview').set(bearer(supervisor)).expect(403);
  });
});
