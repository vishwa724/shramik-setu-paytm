-- Demo scenario — organisations, sites, workers, deployments, users.
--
-- EVERYTHING HERE IS SYNTHETIC. No real person's data appears in this file.
-- Organisations are invented, workers are invented, and every mobile number is
-- drawn from the 90000000xx block so it cannot collide with a live connection.
--
-- The scenario is one principal employer with a two-level contractor chain,
-- which is the structure the whole product exists to make legible: the
-- employer carries statutory liability for workers it does not employ, engaged
-- through a contractor who engaged a sub-contractor.
--
-- NOT re-runnable on a database that already holds it, and deliberately so.
--
-- The system refuses to delete evidence: consent records cannot be deleted at
-- all (migration 003), and workers, deployments and users are referenced by
-- ledger entries that are append-only by rule. Those guarantees are the
-- product. A seed that fought them would be arguing that the demo matters
-- more than the thing being demonstrated.
--
-- So the supported reset is to drop the database — `scripts/demo.sh reset` —
-- and callers skip this file when the scenario is already present.

BEGIN;

-- ── clean out a previous run ──────────────────────────────────────────────
-- Ledger entries are append-only by rule and are deliberately NOT deleted;
-- a demo reset re-posts wages rather than rewriting history.
DELETE FROM attendance_event WHERE site_id IN (
  SELECT id FROM site WHERE employer_id = '11111111-0000-0000-0000-000000000001');
-- app_user is deliberately NOT deleted here.
--
-- ledger_entry.created_by references it, and the ledger is append-only by
-- database rule — so a user who has ever posted a wage entry can never be
-- removed, and should not be. That is the same principle the admin API
-- enforces: users are deactivated, never deleted, because their id is on
-- attendance marks, ledger entries and the audit log.
--
-- 003_users.sql therefore upserts instead, which makes a reset safe without
-- fighting the constraint that exists to protect the evidence.
DELETE FROM consent_record  WHERE worker_id IN (SELECT id FROM worker WHERE shramik_id LIKE 'SSD-%');
DELETE FROM worker_identity WHERE worker_id IN (SELECT id FROM worker WHERE shramik_id LIKE 'SSD-%');
DELETE FROM bank_account    WHERE worker_id IN (SELECT id FROM worker WHERE shramik_id LIKE 'SSD-%');
DELETE FROM deployment WHERE site_id IN (
  SELECT id FROM site WHERE employer_id = '11111111-0000-0000-0000-000000000001');
DELETE FROM worker WHERE shramik_id LIKE 'SSD-%';
DELETE FROM gang    WHERE site_id IN (
  SELECT id FROM site WHERE employer_id = '11111111-0000-0000-0000-000000000001');
DELETE FROM site    WHERE employer_id = '11111111-0000-0000-0000-000000000001';
DELETE FROM project WHERE employer_id = '11111111-0000-0000-0000-000000000001';
DELETE FROM organisation WHERE id IN (
  '11111111-0000-0000-0000-000000000003',
  '11111111-0000-0000-0000-000000000002',
  '11111111-0000-0000-0000-000000000001');

-- ── the contractor chain ──────────────────────────────────────────────────
INSERT INTO organisation
  (id, legal_name, display_name, org_type, parent_id, cin, pan, gstin, state,
   licence_number, licence_expiry, contact_name, contact_mobile, contact_email)
VALUES
  ('11111111-0000-0000-0000-000000000001',
   'Bharat Infra Development Limited', 'Bharat Infra', 'PRINCIPAL_EMPLOYER', NULL,
   'L45200DL2009PLC000001', 'AABCB1234K', '07AABCB1234K1Z5', 'DL',
   NULL, NULL, 'Meera Krishnan', '9000000101', 'demo-employer@example.invalid'),

  -- Licence expires inside the demo window, so the compliance view has a real
  -- expiry to surface rather than a hypothetical one.
  ('11111111-0000-0000-0000-000000000002',
   'Shreeram Construction Company Private Limited', 'Shreeram Construction',
   'CONTRACTOR', '11111111-0000-0000-0000-000000000001',
   'U45200DL2014PTC000002', 'AAFCS5678L', '07AAFCS5678L1Z3', 'DL',
   'CLRA/DL/2024/00417', CURRENT_DATE + 54, 'Rajesh Gupta', '9000000102',
   'demo-contractor@example.invalid'),

  ('11111111-0000-0000-0000-000000000003',
   'Maa Durga Labour Suppliers', 'Maa Durga Labour',
   'SUB_CONTRACTOR', '11111111-0000-0000-0000-000000000002',
   NULL, 'AAGFM9012N', NULL, 'HR',
   'CLRA/HR/2025/01188', CURRENT_DATE + 210, 'Sunil Yadav', '9000000103',
   'demo-subcontractor@example.invalid');

-- ── project and sites ─────────────────────────────────────────────────────
INSERT INTO project (id, employer_id, name, code, start_date)
VALUES ('11111111-0000-0000-0000-00000000000a',
        '11111111-0000-0000-0000-000000000001',
        'Dwarka Expressway — Package 3', 'DEP-3', CURRENT_DATE - 400);

-- Geofences are real polygons around real places, because a geofence drawn
-- loosely is the single most common source of false anomaly flags and the
-- demo should show the honest behaviour. Coordinates are (lon, lat).
INSERT INTO site
  (id, employer_id, project_id, name, address_line, district, state,
   geofence, geofence_buffer_m, wage_cycle, wage_due_day, status, opened_on)
VALUES
  ('11111111-0000-0000-0000-0000000000b1',
   '11111111-0000-0000-0000-000000000001',
   '11111111-0000-0000-0000-00000000000a',
   'Dwarka Sector 21 — Viaduct', 'Sector 21, Dwarka', 'South West Delhi', 'DL',
   polygon '((77.0430,28.5900),(77.0490,28.5900),(77.0490,28.5945),(77.0430,28.5945))',
   75, 'MONTHLY', 7, 'ACTIVE', CURRENT_DATE - 380),

  ('11111111-0000-0000-0000-0000000000b2',
   '11111111-0000-0000-0000-000000000001',
   '11111111-0000-0000-0000-00000000000a',
   'Gurugram Sector 82 — Interchange', 'Sector 82, Gurugram', 'Gurugram', 'HR',
   polygon '((76.9770,28.3875),(76.9835,28.3875),(76.9835,28.3925),(76.9770,28.3925))',
   75, 'MONTHLY', 7, 'ACTIVE', CURRENT_DATE - 300);

COMMIT;
