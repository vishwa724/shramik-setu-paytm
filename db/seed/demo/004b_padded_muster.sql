-- A padded muster: three "workers" who do not exist.
--
-- SYNTHETIC, and deliberately built to pass every hard rule in the attendance
-- trigger: the location is spoofed to the site centre (inside the fence, good
-- accuracy), no liveness check was run (NULL, which the rule treats as
-- unknown), and each mark syncs inside the 36-hour backdating window. The rule
-- engine flags nothing. What gives them away is the shape: enrolled days ago,
-- every mark made in an evening burst on one phone, synced a day late. That is
-- the anomaly model's job (migration 018), and the dashboard shows it.
--
-- Loaded after 004 (which clears the employer's attendance) and before 005, so
-- their days accrue wages like anyone else's until the model flags them.

BEGIN;

INSERT INTO worker
  (id, shramik_id, full_name, mobile, date_of_birth, gender, language,
   home_district, home_state, status, verification_status, primary_skill_grade)
SELECT gen_random_uuid(), 'SSD-9000' || lpad(i::text, 2, '0'),
       (ARRAY['Rakesh Kumar', 'Sonu Kumar', 'Pappu Yadav'])[i],
       '90000901' || lpad(i::text, 2, '0'),
       DATE '1995-01-01' + i * 211, 'M', 'hi-IN',
       'Siwan', 'BR', 'DEPLOYED', 'PENDING', 'L0'
FROM generate_series(1, 3) AS i;

INSERT INTO consent_record
  (worker_id, purpose, notice_version, language, granted_at, granted_via, artefact_ref)
SELECT w.id, p.purpose::consent_purpose, 'v1.2', w.language,
       now() - INTERVAL '8 days', 'SUPERVISOR_APP',
       'demo://consent/' || w.shramik_id || '/' || p.purpose
FROM worker w CROSS JOIN (VALUES ('EMPLOYMENT'), ('PAYMENT')) AS p(purpose)
WHERE w.shramik_id LIKE 'SSD-9000%';

INSERT INTO deployment
  (worker_id, site_id, contractor_id, gang_id, trade, scheduled_employment,
   zone, skill_grade, wage_basis, rate_paise, induction_completed_at, start_date, status)
SELECT w.id, '11111111-0000-0000-0000-0000000000b1', '11111111-0000-0000-0000-000000000002',
       '11111111-0000-0000-0000-0000000000c1', 'SHUTTERING', 'CONSTRUCTION',
       'DEFAULT', 'L0', 'DAILY', 70000, NULL, CURRENT_DATE - 7, 'ACTIVE'
FROM worker w WHERE w.shramik_id LIKE 'SSD-9000%';

INSERT INTO attendance_event
  (deployment_id, worker_id, site_id, work_date, status, hours_worked, overtime_hours,
   marked_by, source, device_id, captured_at, synced_at, geo_lon, geo_lat, geo_accuracy_m,
   worker_confirmed)
SELECT d.id, d.worker_id, d.site_id, dates.work_date, 'PRESENT', 8.0, 0,
       g.supervisor_id, 'SUPERVISOR_APP', 'demo-device-padded',
       dates.work_date + TIME '18:35' + (n.k * INTERVAL '4 minutes'),
       dates.work_date + TIME '18:35' + INTERVAL '30 hours',
       77.0460, 28.5922, 8, false
FROM deployment d
JOIN worker w ON w.id = d.worker_id AND w.shramik_id LIKE 'SSD-9000%'
JOIN gang g ON g.id = d.gang_id
CROSS JOIN LATERAL (SELECT substring(w.shramik_id from 9)::int AS k) n
CROSS JOIN LATERAL (
  SELECT gs::date AS work_date
    FROM generate_series(CURRENT_DATE - 6, CURRENT_DATE - 1, INTERVAL '1 day') gs
   WHERE EXTRACT(dow FROM gs) <> 0
) dates;

DO $$
DECLARE v int;
BEGIN
  SELECT count(*) INTO v FROM attendance_event a JOIN worker w ON w.id = a.worker_id
   WHERE w.shramik_id LIKE 'SSD-9000%' AND a.anomaly_flags <> '{}';
  RAISE NOTICE 'padded muster loaded; marks the rules flagged: %', v;
END $$;

COMMIT;
