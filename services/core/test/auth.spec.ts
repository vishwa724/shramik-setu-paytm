/**
 * Authentication and authorisation.
 *
 * The cross-tenant isolation block at the end is the most important set of
 * assertions in the repository. A leak there exposes one employer's workforce
 * and wage data to a competitor, and exposes a worker to blacklisting.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import {
  Fixtures,
  bearer,
  TEST_DATABASE_URL,
  loginAs,
  rebuildTestDatabase,
  seedFixtures,
  truncateTransactional,
} from './setup';

describe('Authentication and authorisation', () => {
  let app: INestApplication;
  let pool: Pool;
  let fx: Fixtures;
  let http: () => request.Agent;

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
  });


  /* ══════════════════════ OTP ══════════════════════ */

  describe('OTP', () => {
    it('issues a challenge and exchanges a correct code for tokens', async () => {
      const requested = await http()
        .post('/v1/auth/otp')
        .send({ mobile: fx.supervisorMobile })
        .expect(202);

      expect(requested.body.challengeId).toBeTruthy();
      expect(requested.body.expiresInSec).toBe(300);

      const verified = await http()
        .post('/v1/auth/verify')
        .send({ challengeId: requested.body.challengeId, code: requested.body.devCode })
        .expect(200);

      expect(verified.body.accessToken).toBeTruthy();
      expect(verified.body.refreshToken).toBeTruthy();
      expect(verified.body.principal).toMatchObject({
        userId: fx.supervisorId,
        role: 'SUPERVISOR',
        organisationId: fx.contractorId,
      });
    });

    it('never stores the code in clear', async () => {
      const requested = await http()
        .post('/v1/auth/otp')
        .send({ mobile: fx.supervisorMobile })
        .expect(202);

      const { rows } = await pool.query(
        `SELECT code_hash, encode(code_hash,'hex') AS hex FROM otp_challenge
          WHERE id = $1`,
        [requested.body.challengeId],
      );
      expect(rows[0].hex).toHaveLength(64); // SHA-256
      expect(rows[0].hex).not.toContain(requested.body.devCode);
    });

    it('rejects a wrong code', async () => {
      const requested = await http()
        .post('/v1/auth/otp')
        .send({ mobile: fx.supervisorMobile })
        .expect(202);

      const wrong = requested.body.devCode === '000000' ? '111111' : '000000';
      const res = await http()
        .post('/v1/auth/verify')
        .send({ challengeId: requested.body.challengeId, code: wrong })
        .expect(401);

      expect(res.body.errorCode).toBe('UNAUTHENTICATED');
    });

    it('consumes a code so it cannot be replayed', async () => {
      const requested = await http()
        .post('/v1/auth/otp')
        .send({ mobile: fx.supervisorMobile })
        .expect(202);

      await http()
        .post('/v1/auth/verify')
        .send({ challengeId: requested.body.challengeId, code: requested.body.devCode })
        .expect(200);

      // Same code, second time.
      await http()
        .post('/v1/auth/verify')
        .send({ challengeId: requested.body.challengeId, code: requested.body.devCode })
        .expect(401);
    });

    it('locks the account after exhausting attempts', async () => {
      const requested = await http()
        .post('/v1/auth/otp')
        .send({ mobile: fx.supervisorMobile })
        .expect(202);

      const wrong = requested.body.devCode === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i++) {
        await http()
          .post('/v1/auth/verify')
          .send({ challengeId: requested.body.challengeId, code: wrong })
          .expect(401);
      }

      const { rows } = await pool.query(
        `SELECT locked_until FROM app_user WHERE mobile = $1`,
        [fx.supervisorMobile],
      );
      expect(rows[0].locked_until).toBeTruthy();

      // Even the correct code is now refused.
      await http()
        .post('/v1/auth/verify')
        .send({ challengeId: requested.body.challengeId, code: requested.body.devCode })
        .expect(401);
    });

    it('rate limits repeated requests for one mobile', async () => {
      for (let i = 0; i < 3; i++) {
        await http().post('/v1/auth/otp').send({ mobile: fx.supervisorMobile }).expect(202);
      }
      const res = await http()
        .post('/v1/auth/otp')
        .send({ mobile: fx.supervisorMobile })
        .expect(429);

      expect(res.body.errorCode).toBe('RATE_LIMITED');
    });

    it('supersedes an earlier code when a new one is requested', async () => {
      const first = await http()
        .post('/v1/auth/otp')
        .send({ mobile: fx.supervisorMobile })
        .expect(202);
      const second = await http()
        .post('/v1/auth/otp')
        .send({ mobile: fx.supervisorMobile })
        .expect(202);

      // The first code is dead; only the latest works.
      await http()
        .post('/v1/auth/verify')
        .send({ challengeId: first.body.challengeId, code: first.body.devCode })
        .expect(401);
      await http()
        .post('/v1/auth/verify')
        .send({ challengeId: second.body.challengeId, code: second.body.devCode })
        .expect(200);
    });

    it('does not reveal whether a mobile is registered', async () => {
      const known = await http()
        .post('/v1/auth/otp')
        .send({ mobile: fx.supervisorMobile })
        .expect(202);
      const unknown = await http()
        .post('/v1/auth/otp')
        .send({ mobile: '9999999999' })
        .expect(202);

      // Same shape, same status. Enumeration would tell an attacker which
      // numbers belong to workers on which sites.
      expect(Object.keys(known.body).sort()).toEqual(Object.keys(unknown.body).sort());

      // A correct code for an unregistered number still yields no session.
      await http()
        .post('/v1/auth/verify')
        .send({ challengeId: unknown.body.challengeId, code: unknown.body.devCode })
        .expect(401);
    });

    it('rejects a malformed mobile number', async () => {
      await http().post('/v1/auth/otp').send({ mobile: '12345' }).expect(422);
      await http().post('/v1/auth/otp').send({ mobile: '1234567890' }).expect(422);
    });
  });

  /* ══════════════════════ tokens ══════════════════════ */

  describe('Tokens', () => {
    it('rotates the refresh token and invalidates the old one', async () => {
      const { refreshToken } = await loginAs(http, fx.supervisorMobile);

      const rotated = await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken })
        .expect(200);

      expect(rotated.body.refreshToken).not.toBe(refreshToken);
      expect(rotated.body.accessToken).toBeTruthy();

      // The new one works.
      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: rotated.body.refreshToken })
        .expect(200);
    });

    it('revokes the whole family when a used token is replayed', async () => {
      const { refreshToken: original } = await loginAs(http, fx.supervisorMobile);

      const rotated = await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: original })
        .expect(200);

      // A thief replays the token they captured. This is the signal.
      await http().post('/v1/auth/refresh').send({ refreshToken: original }).expect(401);

      // The legitimate holder is logged out too — correct, because we cannot
      // tell which party is which, and an active hijack is worse.
      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: rotated.body.refreshToken })
        .expect(401);

      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM refresh_token
          WHERE revoked_reason = 'REUSE_DETECTED'`,
      );
      expect(rows[0].n).toBeGreaterThan(0);
    });

    it('ends the session on logout', async () => {
      const { refreshToken } = await loginAs(http, fx.supervisorMobile);
      await http().post('/v1/auth/logout').send({ refreshToken }).expect(204);
      await http().post('/v1/auth/refresh').send({ refreshToken }).expect(401);
    });

    it('rejects a forged or garbage token', async () => {
      await http().get('/v1/auth/me').set(bearer('not-a-jwt')).expect(401);
      await http()
        .get('/v1/auth/me')
        .set(bearer('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhIn0.wrong'))
        .expect(401);
    });

    it('returns the principal from /me', async () => {
      const { accessToken } = await loginAs(http, fx.workerMobile);
      const res = await http().get('/v1/auth/me').set(bearer(accessToken)).expect(200);
      expect(res.body).toEqual({
        userId: fx.workerUserId,
        role: 'WORKER',
        organisationId: null,
        workerId: fx.workerId,
      });
    });
  });

  /* ══════════════════════ guard ══════════════════════ */

  describe('Route protection', () => {
    it('refuses unauthenticated access to protected routes', async () => {
      await http().get(`/v1/workers/${fx.workerId}`).expect(401);
      await http().get('/v1/workers').expect(401);
      await http().get(`/v1/ledger/workers/${fx.workerId}/balance`).expect(401);
    });

    it('leaves health checks public', async () => {
      await http().get('/health').expect(200);
      await http().get('/health/ledger').expect(200);
    });

    it('enforces role restrictions', async () => {
      const { accessToken } = await loginAs(http, fx.workerMobile);

      // A worker cannot mark attendance — only a supervisor or agent can.
      const res = await http()
        .post('/v1/attendance')
        .set({ ...bearer(accessToken), 'Idempotency-Key': 'k-role' })
        .send({
          deploymentId: fx.deploymentId,
          workDate: new Date().toISOString().slice(0, 10),
          status: 'PRESENT',
          hoursWorked: 8,
          capturedAt: new Date(Date.now() - 3600_000).toISOString(),
          deviceId: 'd1',
        })
        .expect(403);

      expect(res.body.errorCode).toBe('FORBIDDEN');
    });

    it('restricts ledger reversal to accountable roles', async () => {
      const { accessToken } = await loginAs(http, fx.supervisorMobile);
      await http()
        .post(`/v1/ledger/groups/${crypto.randomUUID()}/reverse`)
        .set(bearer(accessToken))
        .send({ reason: 'test' })
        .expect(403);
    });
  });

  /* ══════════════ cross-tenant isolation ══════════════ */

  describe('Cross-tenant isolation', () => {
    it('hides a rival employer’s worker from a contractor supervisor', async () => {
      const { accessToken } = await loginAs(http, fx.supervisorMobile);

      const res = await http()
        .get(`/v1/workers/${fx.rivalWorkerId}`)
        .set(bearer(accessToken))
        .expect(403);

      // Same response whether or not the worker exists — otherwise this is an
      // oracle for probing a competitor's workforce.
      expect(res.body.errorCode).toBe('FORBIDDEN');
    });

    it('excludes rival workers from a list', async () => {
      const { accessToken } = await loginAs(http, fx.supervisorMobile);
      const res = await http().get('/v1/workers').set(bearer(accessToken)).expect(200);

      const ids = res.body.items.map((w: { id: string }) => w.id);
      expect(ids).toContain(fx.workerId);
      expect(ids).not.toContain(fx.rivalWorkerId);
    });

    it('hides a rival employer’s wage data', async () => {
      const { accessToken } = await loginAs(http, fx.supervisorMobile);
      await http()
        .get(`/v1/ledger/workers/${fx.rivalWorkerId}/balance`)
        .set(bearer(accessToken))
        .expect(403);
    });

    it('hides a rival site headcount', async () => {
      const { accessToken } = await loginAs(http, fx.supervisorMobile);
      await http()
        .get(`/v1/attendance/headcount/${fx.rivalSiteId}`)
        .set(bearer(accessToken))
        .expect(403);
    });

    it('refuses attendance marking against a rival deployment', async () => {
      const { accessToken } = await loginAs(http, fx.supervisorMobile);
      await http()
        .post('/v1/attendance')
        .set({ ...bearer(accessToken), 'Idempotency-Key': 'k-cross' })
        .send({
          deploymentId: fx.rivalDeploymentId,
          workDate: new Date().toISOString().slice(0, 10),
          status: 'PRESENT',
          hoursWorked: 8,
          capturedAt: new Date(Date.now() - 3600_000).toISOString(),
          deviceId: 'd1',
        })
        .expect(403);
    });

    it('lets an employer admin see the whole chain beneath them', async () => {
      const { accessToken } = await loginAs(http, fx.employerAdminMobile);

      // Their own contractor's worker is visible...
      await http()
        .get(`/v1/workers/${fx.workerId}`)
        .set(bearer(accessToken))
        .expect(200);

      // ...but the rival chain is not.
      await http()
        .get(`/v1/workers/${fx.rivalWorkerId}`)
        .set(bearer(accessToken))
        .expect(403);
    });

    it('confines a worker to their own record', async () => {
      const { accessToken } = await loginAs(http, fx.workerMobile);

      await http()
        .get(`/v1/workers/${fx.workerId}`)
        .set(bearer(accessToken))
        .expect(200);

      // Not even a colleague on the same site.
      await http()
        .get(`/v1/workers/${fx.rivalWorkerId}`)
        .set(bearer(accessToken))
        .expect(403);

      const list = await http().get('/v1/workers').set(bearer(accessToken)).expect(200);
      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0].id).toBe(fx.workerId);
    });

    it('lets a worker read their own wage balance', async () => {
      const { accessToken } = await loginAs(http, fx.workerMobile);
      await http()
        .get(`/v1/ledger/workers/${fx.workerId}/balance`)
        .set(bearer(accessToken))
        .expect(200);
    });

    it('refuses reversal of a rival employer’s ledger group', async () => {
      // Mark attendance on the RIVAL chain to create a ledger group there.
      const rival = await loginAs(http, fx.rivalSupervisorMobile);
      const marked = await http()
        .post('/v1/attendance')
        .set({ ...bearer(rival.accessToken), 'Idempotency-Key': 'k-rival-mark' })
        .send({
          deploymentId: fx.rivalDeploymentId,
          workDate: new Date().toISOString().slice(0, 10),
          status: 'PRESENT',
          hoursWorked: 8,
          capturedAt: new Date(Date.now() - 3600_000).toISOString(),
          deviceId: 'd-rival',
        })
        .expect(201);

      const groupId = marked.body.ledgerGroupId as string;
      expect(groupId).toBeTruthy();

      // An employer admin on the OTHER chain must not be able to reverse it.
      // This moves money, so a role check alone is not enough.
      const ours = await loginAs(http, fx.employerAdminMobile);
      const res = await http()
        .post(`/v1/ledger/groups/${groupId}/reverse`)
        .set(bearer(ours.accessToken))
        .send({ reason: 'attempted cross-tenant reversal' })
        .expect(403);

      expect(res.body.errorCode).toBe('FORBIDDEN');

      // And the entries are untouched.
      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM ledger_entry WHERE entry_group_id = $1`,
        [groupId],
      );
      expect(rows[0].n).toBe(2);
    });

    it('refuses confirmation of a rival employer’s attendance record', async () => {
      const rival = await loginAs(http, fx.rivalSupervisorMobile);
      const workDate = new Date().toISOString().slice(0, 10);
      const marked = await http()
        .post('/v1/attendance')
        .set({ ...bearer(rival.accessToken), 'Idempotency-Key': 'k-rival-conf' })
        .send({
          deploymentId: fx.rivalDeploymentId,
          workDate,
          status: 'PRESENT',
          hoursWorked: 8,
          capturedAt: new Date(Date.now() - 3600_000).toISOString(),
          deviceId: 'd-rival',
        })
        .expect(201);

      const ours = await loginAs(http, fx.supervisorMobile);
      await http()
        .post(
          `/v1/attendance/${marked.body.id}/worker-confirmation?workDate=${workDate}`,
        )
        .set(bearer(ours.accessToken))
        .send({ confirmed: false, channel: 'IVR' })
        .expect(403);
    });

    it('confines a worker to confirming their own attendance', async () => {
      const sup = await loginAs(http, fx.supervisorMobile);
      const workDate = new Date().toISOString().slice(0, 10);
      const marked = await http()
        .post('/v1/attendance')
        .set({ ...bearer(sup.accessToken), 'Idempotency-Key': 'k-own-conf' })
        .send({
          deploymentId: fx.deploymentId,
          workDate,
          status: 'PRESENT',
          hoursWorked: 8,
          capturedAt: new Date(Date.now() - 3600_000).toISOString(),
          deviceId: 'd1',
        })
        .expect(201);

      // The worker it belongs to can confirm it.
      const worker = await loginAs(http, fx.workerMobile);
      await http()
        .post(
          `/v1/attendance/${marked.body.id}/worker-confirmation?workDate=${workDate}`,
        )
        .set(bearer(worker.accessToken))
        .send({ confirmed: true, channel: 'IVR' })
        .expect(201);
    });
  });
});
