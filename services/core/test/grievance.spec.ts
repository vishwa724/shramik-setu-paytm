/**
 * Grievances.
 *
 * The feature is not "store a complaint". It is "a worker can say something is
 * wrong about the person who pays him, and that person does not get to read it
 * first". Almost every test here is about who can see what.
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

describe('Grievances', () => {
  let app: INestApplication;
  let pool: Pool;
  let fx: Fixtures;
  let http: () => request.Agent;

  let workerToken: string;
  let employerToken: string;
  let contractorToken: string;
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

  beforeEach(async () => {
    await truncateTransactional(pool);
    fx = await seedFixtures(pool);
    ({ accessToken: workerToken } = await loginAs(http, fx.workerMobile));
    ({ accessToken: employerToken } = await loginAs(http, fx.employerAdminMobile));
    ({ accessToken: contractorToken } = await loginAs(http, fx.contractorAdminMobile));
    ({ accessToken: rivalToken } = await loginAs(http, fx.rivalSupervisorMobile));
  });

  const complaint = (over: Record<string, unknown> = {}) => ({
    category: 'WAGE_NOT_PAID',
    description: 'Six days worked in July and nothing has been paid.',
    language: 'bho-IN',
    ...over,
  });

  const raise = async (over: Record<string, unknown> = {}) => {
    const res = await http()
      .post('/v1/grievances')
      .set(bearer(workerToken))
      .send(complaint(over))
      .expect(201);
    return res.body as { id: string; reference: string };
  };

  /* ─────────────────────────── raising ─────────────────────────── */

  it('gives the worker a reference he can repeat over the phone', async () => {
    const res = await http()
      .post('/v1/grievances')
      .set(bearer(workerToken))
      .send(complaint())
      .expect(201);

    expect(res.body.reference).toMatch(/^SS-\d{2}-\d{6}$/);
    expect(res.body.status).toBe('OPEN');
    expect(res.body.message).toContain(res.body.reference);
  });

  it('derives the site and contractor rather than trusting the caller', async () => {
    // A worker does not know his contractor's organisation id, and a caller who
    // does must not get to choose which employer sees the complaint.
    const { id } = await raise();
    const row = await pool.query(
      'SELECT site_id, contractor_id, employer_id FROM grievance WHERE id = $1',
      [id],
    );
    expect(row.rows[0].site_id).toBe(fx.siteId);
    expect(row.rows[0].contractor_id).toBe(fx.contractorId);
    expect(row.rows[0].employer_id).toBe(fx.principalEmployerId);
  });

  it('accepts a recording with no words at all', async () => {
    // The whole point of the voice channel. A worker who cannot write must not
    // be reduced to a category code.
    const res = await http()
      .post('/v1/grievances')
      .set(bearer(workerToken))
      .send({ category: 'HARASSMENT', audioRef: 'obj/grievance/abc.opus', language: 'mai-IN' })
      .expect(201);
    expect(res.body.reference).toBeTruthy();
  });

  it('refuses a grievance with neither words nor a recording', async () => {
    await http()
      .post('/v1/grievances')
      .set(bearer(workerToken))
      .send({ category: 'OTHER' })
      .expect(422);
  });

  it('does not let a contractor file a grievance', async () => {
    // A complaint filed by the party being complained about is not a complaint.
    await http()
      .post('/v1/grievances')
      .set(bearer(contractorToken))
      .send(complaint())
      .expect(403);
  });

  it('files under the worker in the token, not the one in the body', async () => {
    // A worker naming somebody else must not be able to file in their name.
    const { id } = await raise({ workerId: fx.rivalWorkerId });
    const row = await pool.query('SELECT worker_id FROM grievance WHERE id = $1', [id]);
    expect(row.rows[0].worker_id).toBe(fx.workerId);
  });

  /* ──────────────────── who can see it — the point ──────────────────── */

  describe('visibility', () => {
    it('reaches the principal employer immediately', async () => {
      await raise();
      const res = await http().get('/v1/grievances').set(bearer(employerToken)).expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.openTotal).toBe(1);
    });

    it('is HIDDEN from the contractor it is about', async () => {
      // The load-bearing assertion of this whole feature. A complaints box the
      // accused reads first is a list of people to punish.
      await raise();
      const res = await http().get('/v1/grievances').set(bearer(contractorToken)).expect(200);
      expect(res.body.items).toHaveLength(0);
    });

    it('is not found by the contractor even by id', async () => {
      const { id } = await raise();
      // 404, not 403 — otherwise the contractor can tell "exists but hidden"
      // from "does not exist", which is the same as being told.
      await http().get(`/v1/grievances/${id}`).set(bearer(contractorToken)).expect(404);
    });

    it('becomes visible once the employer directs it to the contractor', async () => {
      const { id } = await raise();
      await http()
        .post(`/v1/grievances/${id}/disclose`)
        .set(bearer(employerToken))
        .send({ note: 'Contractor to respond within 7 days' })
        .expect(201);

      const res = await http().get('/v1/grievances').set(bearer(contractorToken)).expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0].disclosedToContractor).toBe(true);
    });

    it('does not let the contractor disclose it to himself', async () => {
      const { id } = await raise();
      await http()
        .post(`/v1/grievances/${id}/disclose`)
        .set(bearer(contractorToken))
        .send({})
        .expect(403);
    });

    it('never crosses to a rival employer', async () => {
      await raise();
      const res = await http().get('/v1/grievances').set(bearer(rivalToken)).expect(200);
      expect(res.body.items).toHaveLength(0);
    });

    it('shows the worker his own grievance', async () => {
      const { id, reference } = await raise();
      const res = await http().get(`/v1/grievances/${id}`).set(bearer(workerToken)).expect(200);
      expect(res.body.reference).toBe(reference);
    });

    it('reports the presence of audio without serving it', async () => {
      // Fetching a recording is a separate, separately-audited request.
      const { id } = await raise({ audioRef: 'obj/grievance/xyz.opus' });
      const res = await http().get(`/v1/grievances/${id}`).set(bearer(employerToken)).expect(200);
      expect(res.body.hasAudio).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain('obj/grievance/xyz.opus');
    });
  });

  /* ─────────────────────────── the history ─────────────────────────── */

  describe('the history', () => {
    it('records every move, with who and when', async () => {
      const { id } = await raise();
      await http()
        .patch(`/v1/grievances/${id}`)
        .set(bearer(employerToken))
        .send({ status: 'ACKNOWLEDGED', note: 'Payroll asked to confirm the July cycle' })
        .expect(200);
      await http()
        .patch(`/v1/grievances/${id}`)
        .set(bearer(employerToken))
        .send({ status: 'RESOLVED', note: 'Six days paid on 24 August; worker confirmed' })
        .expect(200);

      const res = await http().get(`/v1/grievances/${id}`).set(bearer(employerToken)).expect(200);
      expect(res.body.status).toBe('RESOLVED');
      expect(res.body.history.map((h: { toStatus: string }) => h.toStatus))
        .toEqual(['OPEN', 'ACKNOWLEDGED', 'RESOLVED']);
      expect(res.body.resolvedAt).toBeTruthy();
    });

    it('cannot be rewritten, even from SQL', async () => {
      // The same device as the ledger. The rule has to survive a future
      // developer with a psql session, not just application code.
      const { id } = await raise();
      const before = await pool.query(
        'SELECT note FROM grievance_event WHERE grievance_id = $1', [id]);

      await pool.query(`UPDATE grievance_event SET note = 'nothing happened'`);
      await pool.query(`DELETE FROM grievance_event`);

      const after = await pool.query(
        'SELECT note FROM grievance_event WHERE grievance_id = $1', [id]);
      expect(after.rows).toHaveLength(before.rows.length);
      expect(after.rows[0].note).toBe(before.rows[0].note);
    });

    it('refuses to close a grievance without a reason', async () => {
      // "Resolved" with no words is how a backlog gets cleared without
      // anything being fixed — the exact failure this feature exposes.
      const { id } = await raise();
      await http()
        .patch(`/v1/grievances/${id}`)
        .set(bearer(employerToken))
        .send({ status: 'RESOLVED' })
        .expect(422);
    });
  });

  /* ─────────────────────────── the worker's own power ─────────────────────────── */

  it('lets the worker withdraw his own grievance', async () => {
    const { id } = await raise();
    await http()
      .patch(`/v1/grievances/${id}`)
      .set(bearer(workerToken))
      .send({ status: 'WITHDRAWN', note: 'Paid on 22 August' })
      .expect(200);
  });

  it('does not let the worker mark his own grievance resolved', async () => {
    // If he could, it could be marked for him — by whoever is holding the
    // handset, which on a site is not always him.
    const { id } = await raise();
    await http()
      .patch(`/v1/grievances/${id}`)
      .set(bearer(workerToken))
      .send({ status: 'RESOLVED', note: 'all fine' })
      .expect(422);
  });

  it('does not let a worker touch somebody else\'s grievance', async () => {
    const { id } = await raise();
    const { accessToken: rivalWorker } = await loginAs(http, fx.rivalSupervisorMobile);
    await http()
      .patch(`/v1/grievances/${id}`)
      .set(bearer(rivalWorker))
      .send({ status: 'WITHDRAWN' })
      .expect(404);
  });
});
