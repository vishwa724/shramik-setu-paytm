/**
 * User administration.
 *
 * The assertions that matter most here are the cross-tenant ones. A contractor
 * admin is a legitimate administrator, and the whole risk of adding this
 * module is that they become an administrator of somebody else's people.
 * ADR 0005 requires a cross-tenant test for anything organisation-scoped;
 * three of the earlier holes in this codebase were found exactly this way.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import {
  TEST_DATABASE_URL,
  bearer,
  loginAs,
  rebuildTestDatabase,
  seedFixtures,
  truncateTransactional,
  type Fixtures,
} from './setup';

describe('User administration', () => {
  let app: INestApplication;
  let pool: Pool;
  let http: () => request.Agent;
  let fx: Fixtures;

  // A mobile block that cannot collide with anything the fixtures create.
  let nextMobile = 7000000000;
  const freshMobile = () => String(++nextMobile);

  beforeAll(async () => {
    rebuildTestDatabase();
    pool = new Pool({ connectionString: TEST_DATABASE_URL });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();

    http = () => request(app.getHttpServer());
  });

  beforeEach(async () => {
    await truncateTransactional(pool);
    fx = await seedFixtures(pool);
    // Each test logs in several times; the per-mobile OTP limit is three.
    await pool.query("DELETE FROM otp_challenge");
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  const adminToken = async () =>
    (await loginAs(http, fx.employerAdminMobile)).accessToken;

  /* ─────────────────────────── creating ─────────────────────────── */

  it('creates a supervisor login inside its own organisation', async () => {
    const token = await adminToken();
    const mobile = freshMobile();

    const res = await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({
        mobile,
        fullName: 'Kamla Devi',
        role: 'SUPERVISOR',
        organisationId: fx.contractorId,
        language: 'hi-IN',
      })
      .expect(201);

    expect(res.body.mobile).toBe(mobile);
    expect(res.body.role).toBe('SUPERVISOR');
    expect(res.body.isActive).toBe(true);
    expect(res.body.organisationId).toBe(fx.contractorId);
  });

  it('the new login actually works', async () => {
    // Creating a row that cannot sign in would be a convincing-looking
    // no-op, so the test goes all the way through the login path.
    const token = await adminToken();
    const mobile = freshMobile();

    await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({
        mobile,
        fullName: 'Naya Supervisor',
        role: 'SUPERVISOR',
        organisationId: fx.contractorId,
      })
      .expect(201);

    const session = await loginAs(http, mobile);
    expect(session.accessToken).toBeTruthy();
  });

  it('refuses a second login on the same mobile without naming the holder', async () => {
    const token = await adminToken();

    const res = await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({
        mobile: fx.supervisorMobile,
        fullName: 'Someone Else',
        role: 'SUPERVISOR',
        organisationId: fx.contractorId,
      })
      .expect(409);

    expect(res.body.errorCode).toBe('MOBILE_ALREADY_REGISTERED');
    // Telling the caller WHOSE number it is would disclose a person to
    // somebody who only knows their mobile number.
    expect(JSON.stringify(res.body)).not.toContain(fx.supervisorId);
  });

  it('rejects a supervisor with no organisation', async () => {
    // Such a user would be scoped to nothing and see an empty app, which
    // reads as a broken product rather than a misconfiguration.
    const token = await adminToken();

    const res = await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({ mobile: freshMobile(), fullName: 'Orphan Supervisor', role: 'SUPERVISOR' })
      .expect(422);

    expect(res.body.errorCode).toBe('VALIDATION_FAILED');
  });

  it('rejects a worker login not linked to a worker record', async () => {
    const token = await adminToken();

    await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({ mobile: freshMobile(), fullName: 'Unlinked Worker', role: 'WORKER' })
      .expect(422);
  });

  it('will not bind a worker login to a number the worker does not have', async () => {
    // Being allowed to SEE a worker is not being allowed to BE him. An
    // administrator who could create a WORKER login on a handset they control
    // would collect the one-time code themselves and sign in as that worker.
    const token = await adminToken();

    await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({
        mobile: freshMobile(),            // a number the admin controls
        fullName: 'Impersonation Attempt',
        role: 'WORKER',
        workerId: fx.workerId,            // somebody else's worker record
        organisationId: fx.principalEmployerId,
      })
      .expect(403);

    // And the worker still has exactly the one login he started with.
    const n = await pool.query(
      'SELECT count(*)::int AS n FROM app_user WHERE worker_id = $1',
      [fx.workerId],
    );
    expect(n.rows[0].n).toBe(1);
  });

  it('allows a worker login on the number already on his record', async () => {
    // The guard must not block the legitimate case. Deactivate the seeded
    // login first, since one mobile means one login.
    const token = await adminToken();
    await pool.query(`DELETE FROM app_user WHERE worker_id = $1`, [fx.workerId]);

    const w = await pool.query<{ mobile: string }>(
      'SELECT mobile FROM worker WHERE id = $1',
      [fx.workerId],
    );

    await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({
        mobile: w.rows[0]!.mobile,
        fullName: 'Ramesh Kumar',
        role: 'WORKER',
        workerId: fx.workerId,
        organisationId: fx.principalEmployerId,
      })
      .expect(201);
  });

  it('will not grant PLATFORM_ADMIN through the API', async () => {
    // The role that reaches every tenant is not grantable over HTTP. Its
    // blast radius is the whole system, so it is set by a DBA with someone
    // watching.
    const token = await adminToken();

    await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({
        mobile: freshMobile(),
        fullName: 'Escalation Attempt',
        role: 'PLATFORM_ADMIN',
        organisationId: fx.principalEmployerId,
      })
      .expect(422);
  });

  it('will not grant OMBUDSMAN through the API', async () => {
    // OMBUDSMAN resolves to ALL organisations in ScopeService, so granting it
    // is a complete tenant-isolation bypass. A tenant administrator must not
    // be able to reach it on create.
    const token = await adminToken();

    await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({
        mobile: freshMobile(),
        fullName: 'Ombudsman Escalation Attempt',
        role: 'OMBUDSMAN',
        organisationId: fx.principalEmployerId,
      })
      .expect(403);
  });

  it('cannot promote one of its own users to OMBUDSMAN', async () => {
    const token = await adminToken();

    const created = await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({
        mobile: freshMobile(),
        fullName: 'Ordinary Supervisor',
        role: 'SUPERVISOR',
        organisationId: fx.principalEmployerId,
      })
      .expect(201);

    await http()
      .patch(`/v1/admin/users/${created.body.id}`)
      .set(bearer(token))
      .send({ role: 'OMBUDSMAN' })
      .expect(403);

    // The escalation must not have landed in the database either.
    const after = await pool.query('SELECT role FROM app_user WHERE id = $1', [
      created.body.id,
    ]);
    expect(after.rows[0].role).toBe('SUPERVISOR');
  });

  it('cannot promote itself', async () => {
    // The shortest path to the escalation is the administrator editing their
    // own row, so changing your own role is refused outright.
    const token = await adminToken();
    const me = await http().get('/v1/auth/me').set(bearer(token)).expect(200);

    await http()
      .patch(`/v1/admin/users/${me.body.userId}`)
      .set(bearer(token))
      .send({ role: 'OMBUDSMAN' })
      .expect(409);
  });

  /* ──────────────────────── cross-tenant ──────────────────────── */

  it('cannot create a user in a rival organisation', async () => {
    const token = await adminToken();

    const res = await http()
      .post('/v1/admin/users')
      .set(bearer(token))
      .send({
        mobile: freshMobile(),
        fullName: 'Planted User',
        role: 'SUPERVISOR',
        organisationId: fx.rivalContractorId,
      })
      .expect(404);

    // 404 rather than 403: confirming the organisation exists is itself a
    // disclosure to somebody outside its chain.
    expect(res.body.errorCode).toBe('NOT_FOUND');

    const planted = await pool.query(
      'SELECT 1 FROM app_user WHERE organisation_id = $1 AND full_name = $2',
      [fx.rivalContractorId, 'Planted User'],
    );
    expect(planted.rowCount).toBe(0);
  });

  it('cannot edit a user in a rival organisation', async () => {
    const token = await adminToken();

    await http()
      .patch(`/v1/admin/users/${fx.rivalSupervisorId}`)
      .set(bearer(token))
      .send({ isActive: false })
      .expect(404);

    const still = await pool.query('SELECT is_active FROM app_user WHERE id = $1', [
      fx.rivalSupervisorId,
    ]);
    expect(still.rows[0].is_active).toBe(true);
  });

  it('cannot move one of its own users into a rival organisation', async () => {
    const token = await adminToken();

    await http()
      .patch(`/v1/admin/users/${fx.supervisorId}`)
      .set(bearer(token))
      .send({ organisationId: fx.rivalContractorId })
      .expect(404);

    const row = await pool.query('SELECT organisation_id FROM app_user WHERE id = $1', [
      fx.supervisorId,
    ]);
    expect(row.rows[0].organisation_id).not.toBe(fx.rivalContractorId);
  });

  it('never lists a rival organisation’s users', async () => {
    const token = await adminToken();

    const res = await http()
      .get('/v1/admin/users?limit=200')
      .set(bearer(token))
      .expect(200);

    const ids: string[] = res.body.items.map((u: { id: string }) => u.id);
    expect(ids).toContain(fx.supervisorId);
    expect(ids).not.toContain(fx.rivalSupervisorId);
  });

  it('a filter cannot be used to reach across tenants', async () => {
    // Asking for the rival's organisation explicitly must narrow the scoped
    // set, never widen it.
    const token = await adminToken();

    const res = await http()
      .get(`/v1/admin/users?organisationId=${fx.rivalContractorId}`)
      .set(bearer(token))
      .expect(200);

    expect(res.body.items).toHaveLength(0);
    expect(res.body.total).toBe(0);
  });

  /* ────────────────────────── updating ────────────────────────── */

  it('deactivates a user, and the deactivated user cannot sign in', async () => {
    const token = await adminToken();

    await http()
      .patch(`/v1/admin/users/${fx.supervisorId}`)
      .set(bearer(token))
      .send({ isActive: false })
      .expect(200);

    // Deactivation has to actually close the door, not just grey out a row.
    //
    // Note WHERE the door closes. Requesting a code still returns 202 with a
    // code, on purpose: refusing at this step would tell an anonymous caller
    // which mobile numbers have accounts. The block is at verification, so
    // enumeration learns nothing and the deactivated user still gets nowhere.
    const requested = await http()
      .post('/v1/auth/otp')
      .send({ mobile: fx.supervisorMobile })
      .expect(202);

    await http()
      .post('/v1/auth/verify')
      .send({ challengeId: requested.body.challengeId, code: requested.body.devCode })
      .expect(401);
  });

  it('a deactivated user’s existing session cannot be refreshed', async () => {
    // Closing the front door is not enough: someone already signed in holds a
    // refresh token, and without this check they keep it working for as long
    // as they keep using it.
    const { refreshToken } = await loginAs(http, fx.supervisorMobile);
    const token = await adminToken();

    await http()
      .patch(`/v1/admin/users/${fx.supervisorId}`)
      .set(bearer(token))
      .send({ isActive: false })
      .expect(200);

    await http().post('/v1/auth/refresh').send({ refreshToken }).expect(401);
  });

  it('refuses to let an administrator deactivate themselves', async () => {
    // Always a mistake, and one that locks the person who made it out of
    // fixing it.
    const token = await adminToken();

    const res = await http()
      .patch(`/v1/admin/users/${fx.employerAdminId}`)
      .set(bearer(token))
      .send({ isActive: false })
      .expect(409);

    expect(res.body.errorCode).toBe('CANNOT_DEACTIVATE_SELF');
  });

  it('records who changed what', async () => {
    const token = await adminToken();

    await http()
      .patch(`/v1/admin/users/${fx.supervisorId}`)
      .set(bearer(token))
      .send({ role: 'COMPLIANCE_MANAGER' })
      .expect(200);

    const audit = await pool.query(
      `SELECT actor_id, action, subject_id FROM audit_log
        WHERE action = 'user.update' AND subject_id = $1`,
      [fx.supervisorId],
    );
    expect(audit.rowCount).toBe(1);
    expect(audit.rows[0].actor_id).toBe(fx.employerAdminId);
  });

  /* ─────────────────────────── access ─────────────────────────── */

  it('a supervisor cannot reach user administration at all', async () => {
    const { accessToken } = await loginAs(http, fx.supervisorMobile);

    await http().get('/v1/admin/users').set(bearer(accessToken)).expect(403);
    await http()
      .post('/v1/admin/users')
      .set(bearer(accessToken))
      .send({
        mobile: freshMobile(),
        fullName: 'Self Promotion',
        role: 'EMPLOYER_ADMIN',
        organisationId: fx.principalEmployerId,
      })
      .expect(403);
  });

  it('requires authentication', async () => {
    await http().get('/v1/admin/users').expect(401);
  });
});
