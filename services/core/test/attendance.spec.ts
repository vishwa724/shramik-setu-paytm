/**
 * Integration tests for the attendance write path.
 *
 * The critical path in the whole system: a supervisor marks a gang, possibly
 * offline, possibly retrying over a bad connection, and every accepted mark
 * must produce exactly one balanced ledger accrual — no more, no less.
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
  loginAs,
  rebuildTestDatabase,
  seedFixtures,
  truncateTransactional,
} from './setup';

describe('Attendance write path', () => {
  let app: INestApplication;
  let pool: Pool;
  let fx: Fixtures;
  let http: () => request.Agent;
  let token: string;

  beforeAll(async () => {
    rebuildTestDatabase();
    pool = new Pool({ connectionString: TEST_DATABASE_URL });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Same configuration as production, including the body-size limit that a
    // full 500-event offline batch depends on.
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
    // Authenticate as the site supervisor through the real OTP flow.
    ({ accessToken: token } = await loginAs(http, fx.supervisorMobile));
  });

  /** ISO date N days before today. Tests must not rot as the calendar moves. */
  const daysAgo = (n: number): string =>
    new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

  /** A capture timestamp on that work date, recent enough not to be BACKDATED. */
  const capturedOn = (workDate: string): string => {
    const t = new Date(`${workDate}T09:00:00.000Z`).getTime();
    // Cap at "an hour ago" so a same-day mark is never in the future.
    return new Date(Math.min(t, Date.now() - 3_600_000)).toISOString();
  };

  const TODAY = () => daysAgo(0);

  const mark = (over: Record<string, unknown> = {}) => {
    const workDate = (over['workDate'] as string) ?? TODAY();
    return {
      deploymentId: fx.deploymentId,
      workDate,
      status: 'PRESENT',
      hoursWorked: 8,
      overtimeHours: 0,
      capturedAt: capturedOn(workDate),
      deviceId: 'dev-abc-001',
      geo: { lon: 77.084, lat: 28.4235, accuracyM: 12 },
      ...over,
    };
  };

  const headers = (key: string) => ({
    Authorization: `Bearer ${token}`,
    'Idempotency-Key': key,
  });

  /* ─────────────────── single mark ─────────────────── */

  it('records a present day and accrues the correct wage', async () => {
    const res = await http()
      .post('/v1/attendance')
      .set(headers('k-1'))
      .send(mark())
      .expect(201);

    expect(res.body.status).toBe('PRESENT');
    expect(res.body.anomalyFlags).toEqual([]);
    // ₹700/day, no overtime
    expect(res.body.accruedPaise).toBe(70000);
    expect(res.body.accruedDisplay).toBe('₹700.00');
    expect(res.body.ledgerGroupId).toBeTruthy();

    const { rows } = await pool.query(
      // Order by the TEXT value: ordering an enum column sorts by declaration
      // order, which is not alphabetical and would make this assertion brittle.
      `SELECT direction, amount_paise::text AS amt, account_type::text AS account_type
         FROM ledger_entry WHERE entry_group_id = $1 ORDER BY account_type::text`,
      [res.body.ledgerGroupId],
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.account_type)).toEqual([
      'EMPLOYER_WAGE_EXPENSE',
      'WORKER_WAGE_PAYABLE',
    ]);
    // Balanced: one DR, one CR, equal amounts.
    expect(new Set(rows.map((r) => r.direction))).toEqual(new Set(['DR', 'CR']));
    expect(new Set(rows.map((r) => r.amt))).toEqual(new Set(['70000']));
  });

  it('pays overtime at twice the hourly equivalent', async () => {
    const res = await http()
      .post('/v1/attendance')
      .set(headers('k-ot'))
      .send(mark({ overtimeHours: 2 }))
      .expect(201);

    // 70000 + round(2 * 70000/8 * 2) = 70000 + 35000
    expect(res.body.accruedPaise).toBe(105000);
    expect(res.body.accruedDisplay).toBe('₹1,050.00');
  });

  it('accrues nothing for an absent day', async () => {
    const res = await http()
      .post('/v1/attendance')
      .set(headers('k-abs'))
      .send(mark({ status: 'ABSENT', hoursWorked: 0 }))
      .expect(201);

    expect(res.body.accruedPaise).toBe(0);
    expect(res.body.ledgerGroupId).toBeNull();

    const { rows } = await pool.query('SELECT count(*)::int AS n FROM ledger_entry');
    expect(rows[0].n).toBe(0);
  });

  it('flags an out-of-geofence mark but still records and pays it', async () => {
    const res = await http()
      .post('/v1/attendance')
      .set(headers('k-geo'))
      .send(mark({ geo: { lon: 77.2, lat: 28.6, accuracyM: 10 } }))
      .expect(201);

    expect(res.body.anomalyFlags).toContain('OUTSIDE_GEOFENCE');
    // The worker is still paid. Anomalies flag; they never withhold wages.
    expect(res.body.accruedPaise).toBe(70000);
  });

  it('rejects a second mark for the same deployment and date', async () => {
    await http().post('/v1/attendance').set(headers('k-a')).send(mark()).expect(201);

    const res = await http()
      .post('/v1/attendance')
      .set(headers('k-b'))
      .send(mark())
      .expect(409);

    expect(res.body.errorCode).toBe('ATTENDANCE_ALREADY_MARKED');
  });

  it('rejects a PRESENT day with zero hours', async () => {
    const res = await http()
      .post('/v1/attendance')
      .set(headers('k-zero'))
      .send(mark({ hoursWorked: 0 }))
      .expect(422);

    expect(res.body.errorCode).toBe('VALIDATION_FAILED');
    expect(res.body.violations?.[0]?.field).toBe('hoursWorked');
  });

  it('requires authentication', async () => {
    await http()
      .post('/v1/attendance')
      .set({ 'Idempotency-Key': 'k-noauth' })
      .send(mark())
      .expect(401);
  });

  it('requires an idempotency key', async () => {
    await http()
      .post('/v1/attendance')
      .set({ Authorization: `Bearer ${token}` })
      .send(mark())
      .expect(422);
  });

  /* ─────────────────── idempotency ─────────────────── */

  it('replays an identical retry without double-accruing', async () => {
    // Build the payload ONCE. A retry from the app resends the same bytes.
    const payload = mark();

    const first = await http()
      .post('/v1/attendance')
      .set(headers('k-retry'))
      .send(payload)
      .expect(201);
    expect(first.headers['idempotent-replay']).toBe('false');

    const second = await http()
      .post('/v1/attendance')
      .set(headers('k-retry'))
      .send(payload)
      .expect(201);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.body.id).toBe(first.body.id);

    // Crucially: only ONE accrual exists.
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM ledger_entry');
    expect(rows[0].n).toBe(2); // one balanced pair
  });

  it('rejects a reused key carrying a different payload', async () => {
    await http()
      .post('/v1/attendance')
      .set(headers('k-conflict'))
      .send(mark())
      .expect(201);

    const res = await http()
      .post('/v1/attendance')
      .set(headers('k-conflict'))
      .send(mark({ workDate: daysAgo(1) }))
      .expect(409);

    expect(res.body.errorCode).toBe('IDEMPOTENCY_CONFLICT');
  });

  /* ─────────────────── offline bulk sync ─────────────────── */

  it('syncs a week captured offline and accrues each day once', async () => {
    const days = [5, 4, 3, 2, 1].map(daysAgo);
    const res = await http()
      .post('/v1/attendance/bulk-sync')
      .set(headers('k-bulk'))
      .send({
        deviceId: 'dev-abc-001',
        events: days.map((d, i) => mark({ workDate: d, clientRef: `ref-${i}` })),
      })
      .expect(207);

    expect(res.body.accepted).toBe(5);
    expect(res.body.rejected).toBe(0);
    expect(res.body.duplicates).toBe(0);
    expect(res.body.results).toHaveLength(5);
    expect(res.body.results.map((r: { clientRef: string }) => r.clientRef)).toEqual([
      'ref-0', 'ref-1', 'ref-2', 'ref-3', 'ref-4',
    ]);

    const { rows } = await pool.query(
      `SELECT count(*)::int AS pairs FROM ledger_entry
        WHERE account_type = 'WORKER_WAGE_PAYABLE'`,
    );
    expect(rows[0].pairs).toBe(5);
  });

  it('isolates a bad event: one failure never rejects the batch', async () => {
    const res = await http()
      .post('/v1/attendance/bulk-sync')
      .set(headers('k-partial'))
      .send({
        deviceId: 'dev-abc-001',
        events: [
          mark({ workDate: daysAgo(3), clientRef: 'good-1' }),
          // Unknown deployment — must fail alone.
          mark({
            workDate: daysAgo(2),
            clientRef: 'bad-1',
            deploymentId: '00000000-0000-0000-0000-000000000000',
          }),
          mark({ workDate: daysAgo(1), clientRef: 'good-2' }),
        ],
      })
      .expect(207);

    expect(res.body.accepted).toBe(2);
    expect(res.body.rejected).toBe(1);

    const byRef = Object.fromEntries(
      res.body.results.map((r: { clientRef: string }) => [r.clientRef, r]),
    );
    expect(byRef['good-1'].outcome).toBe('ACCEPTED');
    expect(byRef['good-2'].outcome).toBe('ACCEPTED');
    expect(byRef['bad-1'].outcome).toBe('REJECTED');
    // FORBIDDEN, not NOT_FOUND: an unknown deployment id and one belonging to
    // another employer must be indistinguishable, or this endpoint becomes an
    // oracle for probing which deployments exist.
    expect(byRef['bad-1'].errorCode).toBe('FORBIDDEN');

    // The two good days were still paid.
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM ledger_entry
        WHERE account_type = 'WORKER_WAGE_PAYABLE'`,
    );
    expect(rows[0].n).toBe(2);
  });

  it('reports a re-sync of already-synced days as DUPLICATE, not an error', async () => {
    const event = mark({ workDate: daysAgo(2), clientRef: 'r1' });

    await http()
      .post('/v1/attendance/bulk-sync')
      .set(headers('k-sync-1'))
      .send({ deviceId: 'dev-abc-001', events: [event] })
      .expect(207);

    // The app lost the acknowledgement and sent it again under a new key.
    const res = await http()
      .post('/v1/attendance/bulk-sync')
      .set(headers('k-sync-2'))
      .send({ deviceId: 'dev-abc-001', events: [event] })
      .expect(207);

    expect(res.body.duplicates).toBe(1);
    expect(res.body.rejected).toBe(0);
    expect(res.body.results[0].outcome).toBe('DUPLICATE');

    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM ledger_entry
        WHERE account_type = 'WORKER_WAGE_PAYABLE'`,
    );
    expect(rows[0].n).toBe(1);
  });

  it('caps a batch at 500 events', async () => {
    const res = await http()
      .post('/v1/attendance/bulk-sync')
      .set(headers('k-toobig'))
      .send({
        deviceId: 'dev-abc-001',
        events: Array.from({ length: 501 }, (_, i) =>
          mark({ clientRef: `r${i}` }),
        ),
      })
      .expect(422);

    expect(res.body.errorCode).toBe('VALIDATION_FAILED');
  });

  /* ─────────────────── worker confirmation ─────────────────── */

  it('records a worker disputing their own attendance', async () => {
    const created = await http()
      .post('/v1/attendance')
      .set(headers('k-conf'))
      .send(mark())
      .expect(201);

    const res = await http()
      .post(
        `/v1/attendance/${created.body.id}/worker-confirmation?workDate=${TODAY()}`,
      )
      .set({ Authorization: `Bearer ${token}` })
      .send({ confirmed: false, channel: 'IVR' })
      .expect(201);

    expect(res.body).toEqual({ confirmed: false, flagged: true });

    const { rows } = await pool.query(
      `SELECT worker_confirmed FROM attendance_event WHERE id = $1`,
      [created.body.id],
    );
    expect(rows[0].worker_confirmed).toBe(false);
  });

  /* ─────────────────── ledger integrity ─────────────────── */

  it('keeps the hash chain intact across many writes', async () => {
    const days = Array.from({ length: 20 }, (_, i) => daysAgo(i + 1));
    await http()
      .post('/v1/attendance/bulk-sync')
      .set(headers('k-chain'))
      .send({
        deviceId: 'dev-abc-001',
        events: days.map((d, i) => mark({ workDate: d, clientRef: `c${i}` })),
      })
      .expect(207);

    const res = await http().get('/health/ledger').expect(200);
    expect(res.body).toEqual({ chainIntact: true, brokenLinks: 0 });
  });

  it('does not expose a balance earned under an employer the caller has no part in', async () => {
    // The supervisor's own worker also worked, earlier, for a rival employer.
    // Passing the worker gate is permission to ask about this worker; it is
    // not permission to read what a competitor paid him, and least of all his
    // advance_outstanding_paise there.
    // Posted through the ledger's own function so the double-entry balance
    // and the hash chain stay intact — writing raw rows would be refused, and
    // rightly.
    await pool.query(
      `SELECT post_ledger_group(
         jsonb_build_array(
           jsonb_build_object('account_type','EMPLOYER_WAGE_EXPENSE',
                              'account_key','E:' || $2::text || ':2026-01',
                              'direction','DR','amount_paise',999900),
           jsonb_build_object('account_type','WORKER_WAGE_PAYABLE',
                              'account_key','W:' || $1::text || ':E:' || $2::text || ':2026-01',
                              'direction','CR','amount_paise',999900)
         ),
         'adjustment'::ledger_source, gen_random_uuid(), DATE '2026-01-31',
         $1::uuid, $2::uuid, '2026-01')`,
      [fx.workerId, fx.rivalEmployerId],
    );

    const res = await http()
      .get(`/v1/ledger/workers/${fx.workerId}/balance`)
      .set({ Authorization: `Bearer ${token}` })
      .expect(200);

    const rows = res.body as { employerId: string; netPayablePaise: number }[];
    expect(rows.some((r) => r.employerId === fx.rivalEmployerId)).toBe(false);
    expect(rows.reduce((n, r) => n + r.netPayablePaise, 0)).not.toBe(999900);
  });

  it('exposes a derived balance for the worker', async () => {
    await http()
      .post('/v1/attendance/bulk-sync')
      .set(headers('k-bal'))
      .send({
        deviceId: 'dev-abc-001',
        events: [
          mark({ workDate: daysAgo(2), clientRef: 'b1' }),
          mark({ workDate: daysAgo(1), clientRef: 'b2' }),
        ],
      })
      .expect(207);

    // Query WITHOUT a period filter and sum across periods. Near a month
    // boundary the two days fall in different wage periods, and asserting on a
    // single period would fail for two days a month for a reason unrelated to
    // the behaviour under test.
    const res = await http()
      .get(`/v1/ledger/workers/${fx.workerId}/balance`)
      .set({ Authorization: `Bearer ${token}` })
      .expect(200);

    const total = (res.body as { netPayablePaise: number }[]).reduce(
      (sum, row) => sum + row.netPayablePaise,
      0,
    );
    expect(total).toBe(140000);
  });
  /* ───────── the worker's own days, and his own answer (SRS R10) ───────── */

  it('will not replay one caller\'s idempotency key for another caller', async () => {
    // A cached response belongs to the actor who caused it. Without this the
    // second caller is served the first one's body — which for a bulk sync
    // carries their attendance event ids across a tenant boundary.
    const key = 'shared-key-1';
    const payload = {
      deviceId: 'dev-abc-001',
      events: [mark({ workDate: daysAgo(1), clientRef: 'x1' })],
    };

    await http()
      .post('/v1/attendance/bulk-sync')
      .set({ Authorization: `Bearer ${token}`, 'Idempotency-Key': key })
      .send(payload)
      .expect(207);

    // The rival supervisor presents the same key and the same body.
    const { accessToken: rival } = await loginAs(http, fx.rivalSupervisorMobile);
    const res = await http()
      .post('/v1/attendance/bulk-sync')
      .set({ Authorization: `Bearer ${rival}`, 'Idempotency-Key': key })
      .send(payload)
      .expect(409);

    expect(JSON.stringify(res.body)).not.toContain('eventId');
  });

  describe("the worker's own confirmation", () => {
    let workerToken: string;

    beforeEach(async () => {
      ({ accessToken: workerToken } = await loginAs(http, fx.workerMobile));
    });

    const asWorker = () => ({ Authorization: `Bearer ${workerToken}` });

    it('shows the worker the days recorded against him', async () => {
      const d = daysAgo(1);
      await http()
        .post('/v1/attendance')
        .set(headers('k-own-1'))
        .send(mark({ workDate: d }))
        .expect(201);

      const res = await http().get('/v1/attendance/my-days').set(asWorker()).expect(200);

      expect(res.body.days).toHaveLength(1);
      expect(res.body.days[0]).toMatchObject({
        workDate: d,
        status: 'PRESENT',
        hoursWorked: 8,
        // Not yet answered. Null, and specifically not false — a worker who has
        // said nothing has not disputed anything.
        workerConfirmed: null,
      });
      expect(res.body.days[0].siteName).toBeTruthy();
    });

    it('records the confirmation against the day', async () => {
      const d = daysAgo(1);
      const created = await http()
        .post('/v1/attendance')
        .set(headers('k-own-2'))
        .send(mark({ workDate: d }))
        .expect(201);

      await http()
        .post(`/v1/attendance/${created.body.id}/worker-confirmation?workDate=${d}`)
        .set(asWorker())
        .send({ confirmed: true, channel: 'WORKER_APP' })
        .expect(201);

      const res = await http().get('/v1/attendance/my-days').set(asWorker()).expect(200);
      expect(res.body.days[0].workerConfirmed).toBe(true);
    });

    it('records a dispute as a dispute, and flags it', async () => {
      // The reason the feature exists. A day the worker says he did not work
      // must be preserved as his denial, not swallowed as an error.
      const d = daysAgo(1);
      const created = await http()
        .post('/v1/attendance')
        .set(headers('k-own-3'))
        .send(mark({ workDate: d }))
        .expect(201);

      const res = await http()
        .post(`/v1/attendance/${created.body.id}/worker-confirmation?workDate=${d}`)
        .set(asWorker())
        .send({ confirmed: false, channel: 'WORKER_APP' })
        .expect(201);

      expect(res.body).toEqual({ confirmed: false, flagged: true });

      const days = await http().get('/v1/attendance/my-days').set(asWorker()).expect(200);
      expect(days.body.days[0].workerConfirmed).toBe(false);
    });

    it('never shows one worker another worker\'s days', async () => {
      // The route has no id in it, so there is nothing to substitute — but the
      // guarantee is worth a test rather than an argument.
      await http()
        .post('/v1/attendance')
        .set(headers('k-own-4'))
        .send(mark({ workDate: daysAgo(1) }))
        .expect(201);

      const res = await http().get('/v1/attendance/my-days').set(asWorker()).expect(200);

      for (const day of res.body.days as { attendanceId: string }[]) {
        const owner = await pool.query(
          'SELECT worker_id FROM attendance_event WHERE id = $1',
          [day.attendanceId],
        );
        expect(owner.rows[0].worker_id).toBe(fx.workerId);
      }
    });

    it('refuses a supervisor asking for "my" days', async () => {
      // A supervisor is not a worker. Without the role guard this route would
      // quietly return an empty list and look like it worked.
      await http()
        .get('/v1/attendance/my-days')
        .set({ Authorization: `Bearer ${token}` })
        .expect(403);
    });
  });
});
