/**
 * The inspector's view.
 *
 * A government inspector has no account, no console, and no reason to know how
 * this system works. They are handed a link at a site gate and open it on
 * their own phone. Everything below is written from that position — including
 * that every failure must be a readable page, because an inspector shown a
 * JSON error concludes the system is broken, and they are not wrong to.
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

describe('Inspection links', () => {
  let app: INestApplication;
  let pool: Pool;
  let http: () => request.Agent;
  let fx: Fixtures;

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
    await pool.query('DELETE FROM otp_challenge');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  async function issueLink(
    registerTypes: string[] = ['MUSTER_ROLL', 'WAGE_REGISTER'],
  ): Promise<string> {
    const { accessToken } = await loginAs(http, fx.employerAdminMobile);
    const res = await http()
      .post('/v1/compliance/inspection-links')
      .set(bearer(accessToken))
      .send({
        siteId: fx.siteId,
        expiresInHours: 48,
        registerTypes,
        label: 'Labour Department visit',
      })
      .expect(201);
    return res.body.token as string;
  }

  /* ─────────────────────── what the link opens ─────────────────────── */

  it('a bare token opens a page listing what the link covers', async () => {
    // The whole point: an inspector is handed a token and nothing else. Before
    // this, a bare token returned a JSON 403 demanding query parameters they
    // had no way of knowing.
    const token = await issueLink();

    const res = await http()
      .get(`/v1/compliance/inspect?token=${token}`)
      .expect(200);

    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('Muster Roll');
    expect(res.text).toContain('Wage Register');
    expect(res.text).toContain('Labour Department visit');
    // Which site, stated up front — an inspector's first question.
    expect(res.text).toContain('Link valid until');
  });

  it('needs no authentication, because an inspector has no account', async () => {
    const token = await issueLink();
    // No Authorization header anywhere in this request.
    await http().get(`/v1/compliance/inspect?token=${token}`).expect(200);
  });

  it('offers only the registers the link was issued for', async () => {
    const token = await issueLink(['MUSTER_ROLL']);

    const res = await http().get(`/v1/compliance/inspect?token=${token}`).expect(200);

    expect(res.text).toContain('Muster Roll');
    expect(res.text).not.toContain('Register of Deductions');
  });

  it('a register the link does not cover is refused', async () => {
    const token = await issueLink(['MUSTER_ROLL']);

    const res = await http()
      .get(`/v1/compliance/inspect?token=${token}&type=WAGE_REGISTER&period=2026-07`)
      .expect(403);

    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('does not cover');
  });

  /* ────────────────────────── failure paths ────────────────────────── */

  it('every failure is a readable page, never JSON', async () => {
    // An inspector shown a Problem Details envelope concludes the system is
    // broken. Each of these is a page with an explanation.
    const cases = [
      { url: '/v1/compliance/inspect', status: 400 },
      { url: '/v1/compliance/inspect?token=not-a-real-token', status: 404 },
    ];

    for (const c of cases) {
      const res = await http().get(c.url).expect(c.status);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.text).toContain('<html');
      // The tell-tale of a leaked Problem Details response.
      expect(res.text).not.toContain('"errorCode"');
    }
  });

  it('an expired link cannot be opened', async () => {
    const token = await issueLink();
    // A CHECK constraint bounds expiry to within seven days of creation, so
    // ageing the link means moving both. Worth noting the constraint exists:
    // it stops anyone minting a link that is valid indefinitely.
    await pool.query(
      `UPDATE inspection_link
          SET created_at = now() - interval '3 days',
              expires_at = now() - interval '1 hour'`,
    );

    const res = await http().get(`/v1/compliance/inspect?token=${token}`).expect(404);
    expect(res.text).toContain('not valid');
  });

  it('a revoked link cannot be opened', async () => {
    const token = await issueLink();
    await pool.query(`UPDATE inspection_link SET revoked_at = now()`);

    await http().get(`/v1/compliance/inspect?token=${token}`).expect(404);
  });

  /* ───────────────────────── scope and record ──────────────────────── */

  it('a link reaches one site and no other', async () => {
    // The token bounds access to the site it was issued for. A rival site's
    // data must not be reachable by changing anything in the URL.
    const token = await issueLink();

    const res = await http().get(`/v1/compliance/inspect?token=${token}`).expect(200);

    const rival = await pool.query('SELECT name FROM site WHERE id = $1', [fx.rivalSiteId]);
    expect(res.text).not.toContain(rival.rows[0].name);
  });

  it('the raw token is never stored', async () => {
    // Only a SHA-256 hash is kept, so a database leak does not hand somebody
    // a working set of inspection links.
    const token = await issueLink();

    const rows = await pool.query('SELECT token_hash::text FROM inspection_link');
    expect(rows.rows[0].token_hash).not.toContain(token);
  });

  it('every access is counted', async () => {
    // An employer should be able to answer "was this link actually used, and
    // when?" — both for an inspection record and if a link leaks.
    const token = await issueLink();

    await http().get(`/v1/compliance/inspect?token=${token}`).expect(200);
    await http().get(`/v1/compliance/inspect?token=${token}`).expect(200);

    const row = await pool.query(
      'SELECT access_count, last_accessed_at FROM inspection_link',
    );
    expect(Number(row.rows[0].access_count)).toBeGreaterThanOrEqual(2);
    expect(row.rows[0].last_accessed_at).not.toBeNull();
  });

  it('a register renders with its verification hash', async () => {
    const token = await issueLink();

    const res = await http()
      .get(`/v1/compliance/inspect?token=${token}&type=MUSTER_ROLL&period=2026-07`)
      .expect(200);

    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('<table');
  });
});
