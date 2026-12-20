-- Demo logins — one per role, plus supervisors and a few worker accounts.
--
-- SYNTHETIC. Every mobile is in the 900000xxxx block.
--
-- Note what a supervisor IS here: a deployed worker who also holds a login.
-- That is not a modelling shortcut, it is the field reality — the supervisor
-- is usually a senior member of the same gang, employed by the same
-- contractor, which is exactly why attendance he marks needs to be verifiable
-- by someone other than him.

BEGIN;

-- No DELETE. See the note in 001_scenario.sql: ledger_entry.created_by
-- references app_user and the ledger cannot be rewritten, so these are
-- upserted on the unique mobile instead. A re-run refreshes the details and
-- reactivates anyone a demo left switched off.

-- ── staff logins ─────────────────────────────────────────────────────────
INSERT INTO app_user (id, mobile, full_name, role, organisation_id, language, is_active) VALUES
  ('11111111-0000-0000-0000-0000000000f1', '9000000201', 'Demo IT Administrator',
   'PLATFORM_ADMIN', NULL, 'en-IN', true),
  ('11111111-0000-0000-0000-0000000000f2', '9000000202', 'Meera Krishnan',
   'EMPLOYER_ADMIN', '11111111-0000-0000-0000-000000000001', 'en-IN', true),
  ('11111111-0000-0000-0000-0000000000f3', '9000000203', 'Arun Bhatia',
   'COMPLIANCE_MANAGER', '11111111-0000-0000-0000-000000000001', 'en-IN', true),
  ('11111111-0000-0000-0000-0000000000f4', '9000000204', 'Rajesh Gupta',
   'CONTRACTOR_ADMIN', '11111111-0000-0000-0000-000000000002', 'hi-IN', true),
  ('11111111-0000-0000-0000-0000000000f5', '9000000205', 'Sunil Yadav',
   'CONTRACTOR_ADMIN', '11111111-0000-0000-0000-000000000003', 'hi-IN', true)
ON CONFLICT (mobile) DO UPDATE SET
  full_name = EXCLUDED.full_name, role = EXCLUDED.role,
  organisation_id = EXCLUDED.organisation_id, language = EXCLUDED.language,
  is_active = true;

-- ── supervisors — deployed workers who also hold a login ─────────────────
INSERT INTO app_user (id, mobile, full_name, role, organisation_id, language, is_active, worker_id)
SELECT
  ('11111111-0000-0000-0000-0000000000e' || substring(w.shramik_id from 10))::uuid,
  w.mobile, w.full_name, 'SUPERVISOR',
  CASE WHEN w.shramik_id = 'SSD-000003'
       THEN '11111111-0000-0000-0000-000000000003'::uuid
       ELSE '11111111-0000-0000-0000-000000000002'::uuid END,
  w.language, true, w.id
FROM worker w WHERE w.shramik_id IN ('SSD-000001','SSD-000002','SSD-000003')
ON CONFLICT (mobile) DO UPDATE SET
  full_name = EXCLUDED.full_name, role = EXCLUDED.role,
  organisation_id = EXCLUDED.organisation_id, worker_id = EXCLUDED.worker_id,
  is_active = true;

-- ── a few workers with their own login ───────────────────────────────────
-- Deliberately not all sixty. Most workers in a real deployment do not have a
-- smartphone with them on site, and a demo that pretends otherwise is lying
-- about the hardest part of the problem.
INSERT INTO app_user (id, mobile, full_name, role, organisation_id, language, is_active, worker_id)
SELECT gen_random_uuid(), w.mobile, w.full_name, 'WORKER', NULL, w.language, true, w.id
FROM worker w
WHERE w.shramik_id IN ('SSD-000010','SSD-000020','SSD-000030','SSD-000040','SSD-000050')
ON CONFLICT (mobile) DO UPDATE SET
  full_name = EXCLUDED.full_name, role = EXCLUDED.role,
  worker_id = EXCLUDED.worker_id, is_active = true;

-- ── gangs get their supervisor ───────────────────────────────────────────
UPDATE gang SET supervisor_id = u.id
FROM app_user u JOIN worker w ON w.id = u.worker_id
WHERE u.role = 'SUPERVISOR'
  AND gang.id = CASE w.shramik_id
    WHEN 'SSD-000001' THEN '11111111-0000-0000-0000-0000000000c1'::uuid
    WHEN 'SSD-000002' THEN '11111111-0000-0000-0000-0000000000c2'::uuid
    ELSE '11111111-0000-0000-0000-0000000000c3'::uuid END;

COMMIT;
