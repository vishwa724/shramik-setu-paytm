-- Demo scenario 2: customer attendants at company-owned fuel outlets.
--
-- SYNTHETIC. The oil marketing company, its outlets, the forecourt service
-- contractor and every attendant are invented; no real company is depicted.
-- Mobiles sit in the 90000003xx block (workers) and 900000021x (logins).
--
-- The structure is the same one the product exists for: a principal employer
-- (the oil company, which owns and runs the outlet) carries the wage liability
-- for attendants it hires through a service contractor. Outlet = site,
-- forecourt contractor = contractor. Outlets open every day, so each attendant
-- gets one rotating weekly off, and many shifts run 12 hours: 8 normal hours
-- plus 4 of overtime, which the overtime register then has to account for.
--
-- Run after 001-007. Like 001, it is meant for a fresh database.

BEGIN;

-- ── organisations ────────────────────────────────────────────────────────
INSERT INTO organisation
  (id, legal_name, display_name, org_type, parent_id, cin, pan, gstin, state,
   licence_number, licence_expiry, contact_name, contact_mobile, contact_email)
VALUES
  ('22222222-0000-0000-0000-000000000001',
   'Sagarika Fuels Marketing Limited (synthetic demo oil company)', 'Sagarika Fuels (demo)',
   'PRINCIPAL_EMPLOYER', NULL,
   'L23200DL2001PLC000901', 'AABCS0901Q', '07AABCS0901Q1Z2', 'DL',
   NULL, NULL, 'Kavita Menon', '9000000210', 'demo-omc@example.invalid'),
  -- Licence runs out in three weeks: a gap the compliance view should show.
  ('22222222-0000-0000-0000-000000000002',
   'Suvidha Forecourt Services Private Limited', 'Suvidha Forecourt Services',
   'CONTRACTOR', '22222222-0000-0000-0000-000000000001',
   'U74900DL2018PTC000902', 'AAKCS0902R', '07AAKCS0902R1Z9', 'DL',
   'CLRA/DL/2025/00902', CURRENT_DATE + 21, 'Harish Chand', '9000000212',
   'demo-forecourt@example.invalid');

INSERT INTO project (id, employer_id, name, code, start_date)
VALUES ('22222222-0000-0000-0000-00000000000a',
        '22222222-0000-0000-0000-000000000001',
        'Company-owned retail outlets, Delhi sales area', 'COCO-DL', CURRENT_DATE - 900);

INSERT INTO site
  (id, employer_id, project_id, name, address_line, district, state,
   geofence, geofence_buffer_m, wage_cycle, wage_due_day, status, opened_on)
VALUES
  ('22222222-0000-0000-0000-0000000000b1',
   '22222222-0000-0000-0000-000000000001', '22222222-0000-0000-0000-00000000000a',
   'COCO outlet, Rajouri Garden (fuel station)', 'Ring Road, Rajouri Garden', 'West Delhi', 'DL',
   polygon '((77.1195,28.6475),(77.1215,28.6475),(77.1215,28.6490),(77.1195,28.6490))',
   40, 'MONTHLY', 7, 'ACTIVE', CURRENT_DATE - 900),
  ('22222222-0000-0000-0000-0000000000b2',
   '22222222-0000-0000-0000-000000000001', '22222222-0000-0000-0000-00000000000a',
   'COCO outlet, Okhla (fuel station)', 'Mathura Road, Okhla', 'South East Delhi', 'DL',
   polygon '((77.2810,28.5420),(77.2830,28.5420),(77.2830,28.5435),(77.2810,28.5435))',
   40, 'MONTHLY', 7, 'ACTIVE', CURRENT_DATE - 700);

-- One shift crew per outlet.
INSERT INTO gang (id, site_id, contractor_id, name, trade, is_active) VALUES
  ('22222222-0000-0000-0000-0000000000c1', '22222222-0000-0000-0000-0000000000b1',
   '22222222-0000-0000-0000-000000000002', 'Rajouri Garden forecourt crew', 'FORECOURT_ATTENDANT', true),
  ('22222222-0000-0000-0000-0000000000c2', '22222222-0000-0000-0000-0000000000b2',
   '22222222-0000-0000-0000-000000000002', 'Okhla forecourt crew', 'FORECOURT_ATTENDANT', true);

-- Placeholder rates, like the construction rows in 001_minimum_wage_rates.sql:
-- verify against the Delhi notification before any real use.
INSERT INTO minimum_wage_rate
  (state, zone, scheduled_employment, skill_grade,
   daily_rate_paise, monthly_rate_paise,
   effective_from, notification_ref, notification_date, source_url)
VALUES
  ('DL','DEFAULT','SHOPS_ESTABLISHMENTS','L0', 69500, 1807000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),
  ('DL','DEFAULT','SHOPS_ESTABLISHMENTS','L1', 76600, 1993000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL)
ON CONFLICT DO NOTHING;

-- ── attendants ───────────────────────────────────────────────────────────
WITH people(i, full_name, district, home_state, lang, gender, grade) AS (
  VALUES
    (301,'Pappu Kumar','Begusarai','BR','hi-IN','M','L1'),
    (302,'Raju Yadav','Gonda','UP','hi-IN','M','L0'),
    (303,'Sanjay Paswan','Saharsa','BR','mai-IN','M','L0'),
    (304,'Deepak Singh','Bahraich','UP','hi-IN','M','L0'),
    (305,'Vikas Kumar','Nalanda','BR','hi-IN','M','L0'),
    (306,'Arjun Ram','Buxar','BR','bho-IN','M','L0'),
    (307,'Mohan Lal','Basti','UP','hi-IN','M','L1'),
    (308,'Suresh Mandal','Bhagalpur','BR','hi-IN','M','L0'),
    (309,'Ravi Prasad','Gaya','BR','hi-IN','M','L0'),
    (310,'Ajay Nishad','Gorakhpur','UP','bho-IN','M','L0'),
    (311,'Nitin Sharma','Etah','UP','hi-IN','M','L0'),
    (312,'Rinku Devi','Vaishali','BR','hi-IN','F','L0')
)
INSERT INTO worker
  (id, shramik_id, full_name, mobile, date_of_birth, gender, language,
   home_district, home_state, eshram_uan, status, verification_status,
   primary_skill_grade)
SELECT gen_random_uuid(), 'SSD-' || lpad(i::text, 6, '0'), full_name,
       '90000' || lpad(i::text, 5, '0'), DATE '1992-01-01' + (i * 53 % 3000),
       gender::bpchar, lang::language_code, district, home_state::state_code,
       CASE WHEN i % 4 = 0 THEN NULL ELSE lpad((200000000000 + i * 7919)::text, 12, '0') END,
       'DEPLOYED'::worker_status, 'VERIFIED'::verification_status, grade::skill_grade
FROM people;

INSERT INTO worker_identity
  (worker_id, doc_type, masked_number, verification_token, verified_name,
   name_match_score, status, verified_at)
SELECT w.id, 'AADHAAR_OFFLINE',
       lpad(((abs(hashtext(w.shramik_id)) % 9000) + 1000)::text, 4, '0'),
       encode(sha256(w.shramik_id::bytea), 'hex'), w.full_name, 0.97, 'VERIFIED',
       now() - INTERVAL '120 days'
FROM worker w WHERE w.shramik_id BETWEEN 'SSD-000301' AND 'SSD-000312';

INSERT INTO consent_record
  (worker_id, purpose, notice_version, language, granted_at, granted_via, artefact_ref)
SELECT w.id, p.purpose::consent_purpose, 'v1.2', w.language,
       now() - INTERVAL '120 days', 'SUPERVISOR_APP',
       'demo://consent/' || w.shramik_id || '/' || p.purpose
FROM worker w CROSS JOIN (VALUES ('EMPLOYMENT'), ('PAYMENT')) AS p(purpose)
WHERE w.shramik_id BETWEEN 'SSD-000301' AND 'SSD-000312';

INSERT INTO bank_account
  (worker_id, account_number_enc, masked_account, ifsc, bank_name,
   account_holder_name, validation_status, name_match_score, is_primary, validated_at)
SELECT w.id, sha256(w.shramik_id::bytea),
       'XXXXXX' || lpad(((abs(hashtext(w.mobile)) % 9000) + 1000)::text, 4, '0'),
       'SBIN0001234', 'State Bank of India', w.full_name, 'VERIFIED', 0.98, true,
       now() - INTERVAL '118 days'
FROM worker w WHERE w.shramik_id BETWEEN 'SSD-000301' AND 'SSD-000312';

-- Six attendants per outlet, paid a little above the floor. The database
-- refuses a rate below the notified minimum, so these are being checked.
INSERT INTO deployment
  (worker_id, site_id, contractor_id, gang_id, trade, scheduled_employment,
   zone, skill_grade, wage_basis, rate_paise, induction_completed_at,
   start_date, status)
SELECT w.id,
       CASE WHEN n <= 306 THEN '22222222-0000-0000-0000-0000000000b1'
            ELSE '22222222-0000-0000-0000-0000000000b2' END::uuid,
       '22222222-0000-0000-0000-000000000002'::uuid,
       CASE WHEN n <= 306 THEN '22222222-0000-0000-0000-0000000000c1'
            ELSE '22222222-0000-0000-0000-0000000000c2' END::uuid,
       'FORECOURT_ATTENDANT', 'SHOPS_ESTABLISHMENTS', 'DEFAULT',
       w.primary_skill_grade, 'DAILY',
       CASE w.primary_skill_grade WHEN 'L1' THEN 77500 ELSE 70000 END,
       -- Fire-safety induction missing for two attendants: a gap to surface.
       CASE WHEN n IN (305, 311) THEN NULL ELSE now() - INTERVAL '100 days' END,
       CURRENT_DATE - 120, 'ACTIVE'
FROM (SELECT w.*, substring(w.shramik_id from 5)::int AS n
        FROM worker w WHERE w.shramik_id BETWEEN 'SSD-000301' AND 'SSD-000312') w;

-- ── logins ───────────────────────────────────────────────────────────────
INSERT INTO app_user (id, mobile, full_name, role, organisation_id, language, is_active) VALUES
  ('22222222-0000-0000-0000-0000000000f1', '9000000210', 'Kavita Menon (retail head, demo oil company)',
   'EMPLOYER_ADMIN', '22222222-0000-0000-0000-000000000001', 'en-IN', true),
  ('22222222-0000-0000-0000-0000000000f2', '9000000211', 'Farhan Qureshi (compliance, demo oil company)',
   'COMPLIANCE_MANAGER', '22222222-0000-0000-0000-000000000001', 'en-IN', true),
  ('22222222-0000-0000-0000-0000000000f3', '9000000212', 'Harish Chand (forecourt contractor)',
   'CONTRACTOR_ADMIN', '22222222-0000-0000-0000-000000000002', 'hi-IN', true)
ON CONFLICT (mobile) DO UPDATE SET
  full_name = EXCLUDED.full_name, role = EXCLUDED.role,
  organisation_id = EXCLUDED.organisation_id, language = EXCLUDED.language,
  is_active = true;

-- The senior attendant at each outlet is its shift in-charge (supervisor).
INSERT INTO app_user (id, mobile, full_name, role, organisation_id, language, is_active, worker_id)
SELECT gen_random_uuid(), w.mobile, w.full_name, 'SUPERVISOR',
       '22222222-0000-0000-0000-000000000002'::uuid, w.language, true, w.id
FROM worker w WHERE w.shramik_id IN ('SSD-000301','SSD-000307')
ON CONFLICT (mobile) DO UPDATE SET
  full_name = EXCLUDED.full_name, role = EXCLUDED.role,
  organisation_id = EXCLUDED.organisation_id, worker_id = EXCLUDED.worker_id, is_active = true;

INSERT INTO app_user (id, mobile, full_name, role, organisation_id, language, is_active, worker_id)
SELECT gen_random_uuid(), w.mobile, w.full_name, 'WORKER', NULL, w.language, true, w.id
FROM worker w WHERE w.shramik_id = 'SSD-000302'
ON CONFLICT (mobile) DO UPDATE SET
  full_name = EXCLUDED.full_name, role = EXCLUDED.role, worker_id = EXCLUDED.worker_id, is_active = true;

UPDATE gang g SET supervisor_id = u.id
FROM app_user u JOIN worker w ON w.id = u.worker_id
JOIN deployment d ON d.worker_id = w.id
WHERE u.role = 'SUPERVISOR' AND w.shramik_id IN ('SSD-000301','SSD-000307')
  AND g.id = d.gang_id;

-- ── shifts: open every day, one rotating weekly off, many 12-hour shifts ──
INSERT INTO attendance_event
  (deployment_id, worker_id, site_id, work_date, status, hours_worked,
   overtime_hours, absence_reason, marked_by, source, device_id,
   captured_at, synced_at, geo_lon, geo_lat, geo_accuracy_m, worker_confirmed)
SELECT b.deployment_id, b.worker_id, b.site_id, b.work_date, b.status,
       CASE b.status WHEN 'PRESENT' THEN 8.0
                     WHEN 'HALF_DAY' THEN 4.0 ELSE 0 END,
       CASE WHEN b.status = 'PRESENT' AND b.r_ot < 0.35 THEN 4.0 ELSE 0 END,
       CASE b.status WHEN 'ABSENT' THEN 'Did not report for shift' ELSE NULL END,
       b.supervisor_id, 'SUPERVISOR_APP', 'demo-device-forecourt',
       b.work_date + TIME '06:00' + (b.r_off * INTERVAL '20 minutes'),
       b.work_date + TIME '06:30' + (b.r_off * INTERVAL '60 minutes'),
       CASE WHEN b.status = 'ABSENT' THEN NULL ELSE b.centre_lon + (b.r_off - 0.5) * 0.0012 END,
       CASE WHEN b.status = 'ABSENT' THEN NULL ELSE b.centre_lat + (b.r_off - 0.5) * 0.0009 END,
       CASE WHEN b.status = 'ABSENT' THEN NULL ELSE 6 + b.r_off * 10 END,
       b.status = 'PRESENT' AND b.r_off < 0.6
FROM (
  SELECT d.id AS deployment_id, d.worker_id, d.site_id, g.supervisor_id, dates.work_date,
         CASE d.site_id WHEN '22222222-0000-0000-0000-0000000000b1'::uuid THEN 77.1205 ELSE 77.2820 END AS centre_lon,
         CASE d.site_id WHEN '22222222-0000-0000-0000-0000000000b1'::uuid THEN 28.6482 ELSE 28.5427 END AS centre_lat,
         (abs(hashtext(w.shramik_id || dates.work_date::text || ':ot'))  % 10000) / 10000.0 AS r_ot,
         (abs(hashtext(w.shramik_id || dates.work_date::text || ':off')) % 10000) / 10000.0 AS r_off,
         CASE
           WHEN (abs(hashtext(w.shramik_id || dates.work_date::text || ':att')) % 10000) / 10000.0 < 0.03 THEN 'ABSENT'
           ELSE 'PRESENT'
         END::attendance_status AS status
    FROM deployment d
    JOIN worker w ON w.id = d.worker_id AND w.shramik_id BETWEEN 'SSD-000301' AND 'SSD-000312'
    JOIN gang g ON g.id = d.gang_id
    CROSS JOIN LATERAL (
      SELECT gs::date AS work_date
        FROM generate_series(CURRENT_DATE - 41, CURRENT_DATE, INTERVAL '1 day') gs
       -- Outlets open every day, so today's morning shift is already marked.
       -- Each attendant's weekly off falls on a different weekday and is not
       -- marked, as Sundays are not marked on the construction sites.
       WHERE EXTRACT(dow FROM gs)::int <> (substring(w.shramik_id from 5)::int % 7)
    ) dates
) b;

COMMIT;

-- ── wages: posted to the ledger from attendance, as for the construction sites ──
BEGIN;
DO $$
DECLARE r record; v int := 0;
BEGIN
  FOR r IN
    SELECT a.id, a.work_date FROM attendance_event a JOIN worker w ON w.id = a.worker_id
     WHERE w.shramik_id BETWEEN 'SSD-000301' AND 'SSD-000312'
       AND a.status IN ('PRESENT','HALF_DAY')
       AND NOT EXISTS (SELECT 1 FROM ledger_entry le WHERE le.source_type = 'attendance' AND le.source_id = a.id)
     ORDER BY a.work_date, a.id
  LOOP
    PERFORM accrue_wage_for_attendance(r.id, r.work_date);
    v := v + 1;
  END LOOP;
  RAISE NOTICE 'fuel outlets: accrued % shift wage postings', v;
END $$;
COMMIT;

-- ── two complaints that are typical of a forecourt ──────────────────────
BEGIN;
DO $$
DECLARE v_admin uuid;
BEGIN
  SELECT id INTO v_admin FROM app_user WHERE mobile = '9000000210';
  INSERT INTO grievance
    (reference, worker_id, deployment_id, site_id, contractor_id, employer_id,
     category, status, description, language, raised_by, raised_channel,
     disclosed_to_contractor, disclosed_at, created_at)
  SELECT next_grievance_reference(), w.id, d.id, d.site_id, d.contractor_id,
         '22222222-0000-0000-0000-000000000001'::uuid,
         v.category::grievance_category, v.status::grievance_status, v.description,
         w.language, v_admin, v.channel, false, NULL, now() - v.age
    FROM (VALUES
      ('SSD-000304', 'WAGE_NOT_PAID', 'OPEN',
       'I do twelve-hour shifts most days. The contractor says the overtime money will come only at the end of the quarter, not with this month''s wages.',
       'WORKER_APP', interval '4 days'),
      ('SSD-000309', 'UNEXPLAINED_DEDUCTION', 'ACKNOWLEDGED',
       'Money was cut from my wages for a cash shortage at the end of a shift. I was not told how much or why.',
       'CALL_CENTRE', interval '8 days')
    ) AS v(shramik_id, category, status, description, channel, age)
    JOIN worker w ON w.shramik_id = v.shramik_id
    JOIN deployment d ON d.worker_id = w.id AND d.status = 'ACTIVE';
  RAISE NOTICE 'fuel outlets: seeded 2 forecourt complaints';
END $$;
COMMIT;
