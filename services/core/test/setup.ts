/**
 * Integration test harness.
 *
 * These tests run against a REAL PostgreSQL database, not a mock. The whole
 * point of putting invariants in the schema is that they are enforced by
 * PostgreSQL — a mocked database would test nothing that matters.
 *
 * A dedicated `shramik_test` database is created and migrated from scratch so a
 * test run can never touch dev data.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';

const REPO_ROOT = resolve(__dirname, '../../..');
const TEST_DB = process.env['TEST_DB_NAME'] ?? 'shramik_test';

export const TEST_DATABASE_URL =
  process.env['TEST_DATABASE_URL'] ?? `postgres://localhost:5432/${TEST_DB}`;

process.env['DATABASE_URL'] = TEST_DATABASE_URL;
process.env['NODE_ENV'] = 'test';

function psqlEnv(): NodeJS.ProcessEnv {
  return { ...process.env, PGDATABASE: TEST_DB };
}

function run(cmd: string, args: string[], env = process.env): void {
  execFileSync(cmd, args, { env, stdio: 'pipe' });
}

/** Rebuild the test database from migrations. Idempotent and destructive. */
export function rebuildTestDatabase(): void {
  try {
    run('dropdb', ['--if-exists', TEST_DB]);
  } catch {
    /* may not exist */
  }
  run('createdb', [TEST_DB]);

  // Read the directory rather than listing files. A hardcoded list silently
  // drifts every time a migration is added, and the failure surfaces as an
  // unrelated 500 much later.
  const migrationDir = resolve(REPO_ROOT, 'db/migrations');
  const migrations = readdirSync(migrationDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const m of migrations) {
    run('psql', ['-v', 'ON_ERROR_STOP=1', '--quiet', '-d', TEST_DB,
                 '-f', resolve(migrationDir, m)], psqlEnv());
  }
  run('psql', ['-v', 'ON_ERROR_STOP=1', '--quiet', '-d', TEST_DB,
               '-f', resolve(REPO_ROOT, 'db/seed/001_minimum_wage_rates.sql')], psqlEnv());
}

export interface Fixtures {
  principalEmployerId: string;
  contractorId: string;
  siteId: string;
  gangId: string;
  supervisorId: string;
  supervisorMobile: string;
  deploymentId: string;
  workerId: string;
  workerUserId: string;
  workerMobile: string;
  employerAdminId: string;
  employerAdminMobile: string;
  contractorAdminId: string;
  contractorAdminMobile: string;
  /** Haryana — the DESTINATION state: the sites are on its soil. */
  haryanaOfficerMobile: string;
  /** Bihar — the SOURCE state: the workers are its citizens. */
  biharOfficerMobile: string;
  /** Uttar Pradesh — a source state with no citizens in this fixture. */
  upOfficerMobile: string;
  /** A completely separate employer chain, for cross-tenant isolation tests. */
  rivalEmployerId: string;
  rivalContractorId: string;
  rivalSiteId: string;
  rivalSupervisorId: string;
  rivalSupervisorMobile: string;
  rivalWorkerId: string;
  rivalDeploymentId: string;
}

/**
 * Insert a realistic scenario: an EPC principal employer, a labour contractor
 * beneath it, a Gurugram site with a geo-fence, a supervisor, and one skilled
 * worker deployed at ₹700/day against a Haryana zone-A L2 floor of ₹509.
 */
export async function seedFixtures(pool: Pool): Promise<Fixtures> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');

    const pe = await c.query<{ id: string }>(
      `INSERT INTO organisation (legal_name, org_type, state)
       VALUES ('Meridian Infrastructure Ltd','PRINCIPAL_EMPLOYER','HR')
       RETURNING id`);
    const principalEmployerId = pe.rows[0]!.id;

    const con = await c.query<{ id: string }>(
      `INSERT INTO organisation (legal_name, org_type, state, parent_id, licence_number)
       VALUES ('Suresh Labour Contractors','CONTRACTOR','HR',$1,'HR/CL/2026/4471')
       RETURNING id`, [principalEmployerId]);
    const contractorId = con.rows[0]!.id;

    const site = await c.query<{ id: string }>(
      `INSERT INTO site (employer_id, name, district, state, geofence, geofence_buffer_m)
       VALUES ($1,'Sector 62 Tower B','Gurugram','HR',
               polygon('((77.0800,28.4200),(77.0880,28.4200),(77.0880,28.4270),(77.0800,28.4270))'),
               100)
       RETURNING id`, [principalEmployerId]);
    const siteId = site.rows[0]!.id;

    const sup = await c.query<{ id: string }>(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9810012345','Rakesh Yadav','SUPERVISOR',$1)
       RETURNING id`, [contractorId]);
    const supervisorId = sup.rows[0]!.id;

    const gang = await c.query<{ id: string }>(
      `INSERT INTO gang (site_id, contractor_id, name, trade, supervisor_id)
       VALUES ($1,$2,'Shuttering Gang A','SHUTTERING',$3)
       RETURNING id`, [siteId, contractorId, supervisorId]);
    const gangId = gang.rows[0]!.id;

    const worker = await c.query<{ id: string }>(
      `INSERT INTO worker (shramik_id, full_name, mobile, date_of_birth, gender,
                           home_district, home_state, eshram_uan, enrolled_by, status)
       VALUES (generate_shramik_id('HR'),'Ramesh Kumar','9990011223',
               DATE '1992-03-14','M','Madhubani','BR','123456789012',$1,'ACTIVE')
       RETURNING id`, [supervisorId]);
    const workerId = worker.rows[0]!.id;

    const dep = await c.query<{ id: string }>(
      `INSERT INTO deployment (worker_id, site_id, contractor_id, gang_id, trade,
                               zone, skill_grade, wage_basis, rate_paise,
                               start_date, induction_completed_at)
       VALUES ($1,$2,$3,$4,'SHUTTERING_CARPENTER','A','L2','DAILY',70000,
               CURRENT_DATE - INTERVAL '60 days', now())
       RETURNING id`, [workerId, siteId, contractorId, gangId]);
    const deploymentId = dep.rows[0]!.id;

    // The worker's own login, so they can check their wages.
    const wu = await c.query<{ id: string }>(
      `INSERT INTO app_user (mobile, full_name, role, worker_id)
       VALUES ('9990011223','Ramesh Kumar','WORKER',$1)
       RETURNING id`, [workerId]);
    const workerUserId = wu.rows[0]!.id;

    const ea = await c.query<{ id: string }>(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9820011111','Anjali Sharma','EMPLOYER_ADMIN',$1)
       RETURNING id`, [principalEmployerId]);
    const employerAdminId = ea.rows[0]!.id;

    // The contractor's own administrator — the party a worker's grievance is
    // usually ABOUT, and therefore the one whose visibility has to be tested.
    const ca = await c.query<{ id: string }>(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9840033333','Suresh Gupta','CONTRACTOR_ADMIN',$1)
       RETURNING id`, [contractorId]);
    const contractorAdminId = ca.rows[0]!.id;

    // State governments. The fixture is already a corridor — sites in Haryana,
    // workers from Bihar — so these two are the real pair, and the UP officer
    // exists to prove a state cannot read across its own border.
    await c.query(
      `INSERT INTO app_user (mobile, full_name, role, jurisdiction) VALUES
         ('9850044444','Haryana Labour Officer','STATE_LABOUR_DESTINATION','HR'),
         ('9860055555','Bihar Labour Officer','STATE_LABOUR_SOURCE','BR'),
         ('9870066666','UP Labour Officer','STATE_LABOUR_SOURCE','UP')`);

    /* ── A rival employer chain. Nothing here may ever be visible to the
       fixtures above, and vice versa. ── */
    const rpe = await c.query<{ id: string }>(
      `INSERT INTO organisation (legal_name, org_type, state)
       VALUES ('Kumar Constructions Pvt Ltd','PRINCIPAL_EMPLOYER','HR')
       RETURNING id`);
    const rivalEmployerId = rpe.rows[0]!.id;

    const rcon = await c.query<{ id: string }>(
      `INSERT INTO organisation (legal_name, org_type, state, parent_id)
       VALUES ('Vikram Labour Supply','CONTRACTOR','HR',$1)
       RETURNING id`, [rivalEmployerId]);
    const rivalContractorId = rcon.rows[0]!.id;

    const rsite = await c.query<{ id: string }>(
      `INSERT INTO site (employer_id, name, district, state, geofence)
       VALUES ($1,'Sector 90 Phase 2','Gurugram','HR',
               polygon('((77.0300,28.3900),(77.0380,28.3900),(77.0380,28.3970),(77.0300,28.3970))'))
       RETURNING id`, [rivalEmployerId]);
    const rivalSiteId = rsite.rows[0]!.id;

    const rsup = await c.query<{ id: string }>(
      `INSERT INTO app_user (mobile, full_name, role, organisation_id)
       VALUES ('9830022222','Vikram Singh','SUPERVISOR',$1)
       RETURNING id`, [rivalContractorId]);
    const rivalSupervisorId = rsup.rows[0]!.id;

    const rw = await c.query<{ id: string }>(
      `INSERT INTO worker (shramik_id, full_name, mobile, date_of_birth, gender,
                           home_district, home_state, enrolled_by, status)
       VALUES (generate_shramik_id('HR'),'Mohan Das','9990099887',
               DATE '1990-01-20','M','Gaya','BR',$1,'ACTIVE')
       RETURNING id`, [rivalSupervisorId]);
    const rivalWorkerId = rw.rows[0]!.id;

    const rdep = await c.query<{ id: string }>(
      `INSERT INTO deployment (worker_id, site_id, contractor_id, trade,
                               zone, skill_grade, wage_basis, rate_paise,
                               start_date, induction_completed_at)
       VALUES ($1,$2,$3,'MASON','A','L2','DAILY',68000,
               CURRENT_DATE - INTERVAL '30 days', now())
       RETURNING id`, [rivalWorkerId, rivalSiteId, rivalContractorId]);
    const rivalDeploymentId = rdep.rows[0]!.id;

    await c.query('COMMIT');
    return {
      principalEmployerId, contractorId, siteId, gangId,
      supervisorId, supervisorMobile: '9810012345',
      deploymentId, workerId,
      workerUserId, workerMobile: '9990011223',
      employerAdminId, employerAdminMobile: '9820011111',
      contractorAdminId, contractorAdminMobile: '9840033333',
      haryanaOfficerMobile: '9850044444',
      biharOfficerMobile: '9860055555',
      upOfficerMobile: '9870066666',
      rivalEmployerId, rivalContractorId, rivalSiteId,
      rivalSupervisorId, rivalSupervisorMobile: '9830022222',
      rivalWorkerId, rivalDeploymentId,
    };
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}

/** Wipe transactional data between tests, keeping reference data. */
export async function truncateTransactional(pool: Pool): Promise<void> {
  await pool.query(`
    TRUNCATE jurisdiction_lookup, grievance_event, grievance,
             attendance_event, ledger_entry, idempotency_key, audit_log,
             consent_record, bank_account, worker_identity, otp_challenge,
             refresh_token, deployment, gang, worker, site, project,
             app_user, organisation
    RESTART IDENTITY CASCADE`);
}

/** Authorization header for a bearer token. */
export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/**
 * Log in as a fixture user and return a bearer token.
 *
 * Drives the REAL OTP flow rather than minting a JWT directly, so every test
 * that authenticates also exercises request → verify → token issuance.
 */
export async function loginAs(
  http: () => import('supertest').Agent,
  mobile: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  const requested = await http()
    .post('/v1/auth/otp')
    .send({ mobile })
    .expect(202);

  const code = requested.body.devCode as string | undefined;
  if (!code) {
    throw new Error(
      'devCode absent — the test environment must not run with NODE_ENV=production',
    );
  }

  const verified = await http()
    .post('/v1/auth/verify')
    .send({ challengeId: requested.body.challengeId, code })
    .expect(200);

  return {
    accessToken: verified.body.accessToken,
    refreshToken: verified.body.refreshToken,
  };
}

jest.setTimeout(30_000);
