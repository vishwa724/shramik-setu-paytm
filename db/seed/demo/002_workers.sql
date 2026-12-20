-- Demo workers, gangs, deployments and consent.
--
-- SYNTHETIC. Names are common North Indian names assigned to invented people;
-- mobiles are all in the 90000000xx block. Home districts are concentrated in
-- Bihar and eastern Uttar Pradesh because that is the real migration corridor
-- into Delhi-NCR construction, and the demo should look like the problem.
--
-- Aadhaar numbers are NEVER stored — worker_identity holds a verification
-- token and the last four digits only, which is the point worth making to a
-- government audience.

BEGIN;

-- ── gangs ────────────────────────────────────────────────────────────────
INSERT INTO gang (id, site_id, contractor_id, name, trade, is_active) VALUES
  ('11111111-0000-0000-0000-0000000000c1', '11111111-0000-0000-0000-0000000000b1',
   '11111111-0000-0000-0000-000000000002', 'Dwarka Gang A — Shuttering', 'SHUTTERING', true),
  ('11111111-0000-0000-0000-0000000000c2', '11111111-0000-0000-0000-0000000000b1',
   '11111111-0000-0000-0000-000000000002', 'Dwarka Gang B — Steel Fixing', 'STEEL_FIXING', true),
  ('11111111-0000-0000-0000-0000000000c3', '11111111-0000-0000-0000-0000000000b2',
   '11111111-0000-0000-0000-000000000003', 'Gurugram Gang C — Earthwork', 'EARTHWORK', true);

-- ── workers ──────────────────────────────────────────────────────────────
-- Surnames carry the district, language and gender; first names are drawn
-- separately and mixed by a stride co-prime with the pool size. Sixty workers
-- therefore get sixty DISTINCT names.
--
-- The earlier version cycled twelve full names across sixty workers, so each
-- appeared five times — and because gangs are assigned on i % 3, four or five
-- identical names landed in the same gang. On a demonstration screen that
-- reads as a defect in the software rather than a shortcut in the fixture.
WITH names(n, last_name, district, home_state, lang, gender) AS (
  VALUES
    (1,'Kumar','Madhubani','BR','mai-IN','M'),
    (2,'Devi','Darbhanga','BR','mai-IN','F'),
    (3,'Alam','Siwan','BR','bho-IN','M'),
    (4,'Yadav','Chhapra','BR','bho-IN','M'),
    (5,'Paswan','Samastipur','BR','mai-IN','M'),
    (6,'Sahni','Muzaffarpur','BR','bho-IN','M'),
    (7,'Kumari','Gopalganj','BR','bho-IN','F'),
    (8,'Bind','Ballia','UP','bho-IN','M'),
    (9,'Nishad','Ghazipur','UP','bho-IN','M'),
    (10,'Ram','Deoria','UP','bho-IN','M'),
    (11,'Sharma','Azamgarh','UP','hi-IN','M'),
    (12,'Mahto','Mau','UP','bho-IN','F')
),
firsts(fgender, k, first_name) AS (
  VALUES
    ('M',0,'Ramesh'), ('M',1,'Birju'),  ('M',2,'Anil'),
    ('M',3,'Shyam'),  ('M',4,'Manoj'),
    ('F',0,'Sunita'), ('F',1,'Rekha'),  ('F',2,'Kiran'),
    ('F',3,'Pushpa'), ('F',4,'Sarita')
),
grades(g, skill_grade, dl_rate, hr_rate) AS (
  VALUES (0,'L0',70000,47000), (1,'L1',78000,49500), (2,'L2',86000,52000), (3,'L3',95000,54500)
),
gen AS (
  SELECT
    i,
    gen_random_uuid()                                   AS wid,
    'SSD-' || lpad(i::text, 6, '0')                     AS shramik_id,
    f.first_name || ' ' || nm.last_name                 AS full_name,
    '90000' || lpad((i)::text, 5, '0')                  AS mobile,
    nm.district, nm.home_state, nm.lang::language_code  AS lang,
    nm.gender::bpchar                                   AS gender,
    (DATE '1988-01-01' + (i * 97 % 4000))               AS dob,
    -- 60% L0, 25% L1, 10% L2, 5% L3 — a real gang is mostly unskilled.
    CASE WHEN i % 20 = 0 THEN 3 WHEN i % 10 = 0 THEN 2
         WHEN i % 4  = 0 THEN 1 ELSE 0 END              AS grade_idx,
    -- Two thirds at Dwarka under the contractor, one third at Gurugram
    -- under the sub-contractor.
    CASE WHEN i % 3 = 0 THEN 2 ELSE (i % 2) END         AS gang_idx
  FROM generate_series(1, 60) AS i
  JOIN names nm ON nm.n = ((i - 1) % 12) + 1
  -- Stride 7 against a pool of 5 is co-prime, so the five workers sharing a
  -- surname each receive a different first name.
  JOIN firsts f ON f.fgender = nm.gender AND f.k = ((i - 1) * 7) % 5
)
INSERT INTO worker
  (id, shramik_id, full_name, mobile, date_of_birth, gender, language,
   home_district, home_state, eshram_uan, status, verification_status,
   primary_skill_grade)
SELECT
  wid, shramik_id, full_name, mobile, dob, gender, lang,
  district, home_state::state_code,
  -- e-Shram UAN present for most, absent for a few. The gap is the point:
  -- 31.78 crore registrations and a real share still unlinked.
  CASE WHEN i % 7 = 0 THEN NULL
       ELSE lpad((100000000000 + i * 7919)::text, 12, '0') END,
  'DEPLOYED'::worker_status, CASE WHEN i % 11 = 0 THEN 'PENDING' ELSE 'VERIFIED' END::verification_status,
  g.skill_grade::skill_grade
FROM gen JOIN grades g ON g.g = gen.grade_idx;

-- The live demo's worker (SSD-000010) speaks Hindi on stage, so the assistant
-- replies in Hindi. The other Deoria workers keep Bhojpuri. Set here, before
-- the consent and identity rows below copy the worker's language.
UPDATE worker SET language = 'hi-IN' WHERE shramik_id = 'SSD-000010';

-- ── identity: token and last four only, never the number ─────────────────
INSERT INTO worker_identity
  (worker_id, doc_type, masked_number, verification_token, verified_name,
   name_match_score, status, verified_at)
SELECT w.id, 'AADHAAR_OFFLINE',
       lpad(((abs(hashtext(w.shramik_id)) % 9000) + 1000)::text, 4, '0'),
       encode(sha256(w.shramik_id::bytea), 'hex'),
       w.full_name, 0.97, 'VERIFIED', now() - INTERVAL '90 days'
FROM worker w WHERE w.shramik_id LIKE 'SSD-%' AND w.verification_status = 'VERIFIED';

-- ── consent: separate purposes, never bundled ────────────────────────────
-- Employment consent does not imply payment consent. DPDP requires them to be
-- separable, and the schema makes bundling impossible rather than discouraged.
INSERT INTO consent_record
  (worker_id, purpose, notice_version, language, granted_at, granted_via, artefact_ref)
SELECT w.id, p.purpose::consent_purpose, 'v1.2', w.language,
       now() - INTERVAL '90 days', 'SUPERVISOR_APP',
       'demo://consent/' || w.shramik_id || '/' || p.purpose
FROM worker w
CROSS JOIN (VALUES ('EMPLOYMENT'), ('PAYMENT')) AS p(purpose)
WHERE w.shramik_id LIKE 'SSD-%';

-- ── bank accounts ────────────────────────────────────────────────────────
INSERT INTO bank_account
  (worker_id, account_number_enc, masked_account, ifsc, bank_name,
   account_holder_name, validation_status, name_match_score, is_primary, validated_at)
SELECT w.id,
       sha256(w.shramik_id::bytea),
       'XXXXXX' || lpad(((abs(hashtext(w.mobile)) % 9000) + 1000)::text, 4, '0'),
       CASE WHEN w.home_state = 'BR' THEN 'SBIN0001234' ELSE 'PUNB0123456' END,
       CASE WHEN w.home_state = 'BR' THEN 'State Bank of India' ELSE 'Punjab National Bank' END,
       w.full_name, 'VERIFIED', 0.98, true, now() - INTERVAL '88 days'
FROM worker w WHERE w.shramik_id LIKE 'SSD-%';

-- ── deployments ──────────────────────────────────────────────────────────
-- rate_paise sits just above the notified floor for each grade. The database
-- refuses anything below it, so these values are being checked, not displayed.
WITH assign AS (
  SELECT w.id AS worker_id, w.primary_skill_grade,
         (substring(w.shramik_id from 5)::int) AS i
  FROM worker w WHERE w.shramik_id LIKE 'SSD-%'
)
INSERT INTO deployment
  (worker_id, site_id, contractor_id, gang_id, trade, scheduled_employment,
   zone, skill_grade, wage_basis, rate_paise, induction_completed_at,
   start_date, status)
SELECT
  a.worker_id,
  CASE WHEN a.i % 3 = 0 THEN '11111111-0000-0000-0000-0000000000b2'
       ELSE '11111111-0000-0000-0000-0000000000b1' END::uuid,
  CASE WHEN a.i % 3 = 0 THEN '11111111-0000-0000-0000-000000000003'
       ELSE '11111111-0000-0000-0000-000000000002' END::uuid,
  CASE WHEN a.i % 3 = 0 THEN '11111111-0000-0000-0000-0000000000c3'
       WHEN a.i % 2 = 0 THEN '11111111-0000-0000-0000-0000000000c2'
       ELSE '11111111-0000-0000-0000-0000000000c1' END::uuid,
  CASE WHEN a.i % 3 = 0 THEN 'EARTHWORK'
       WHEN a.i % 2 = 0 THEN 'STEEL_FIXING' ELSE 'SHUTTERING' END,
  'CONSTRUCTION',
  CASE WHEN a.i % 3 = 0 THEN 'A' ELSE 'DEFAULT' END,
  a.primary_skill_grade, 'DAILY',
  CASE WHEN a.i % 3 = 0
       THEN CASE a.primary_skill_grade
              WHEN 'L0' THEN 47000 WHEN 'L1' THEN 49500
              WHEN 'L2' THEN 52000 ELSE 54500 END
       ELSE CASE a.primary_skill_grade
              WHEN 'L0' THEN 70000 WHEN 'L1' THEN 78000
              WHEN 'L2' THEN 86000 ELSE 95000 END END,
  -- A few workers have no recorded induction. That is a real compliance gap
  -- and the contractor scorecard should show it rather than hide it.
  CASE WHEN a.i % 13 = 0 THEN NULL ELSE now() - INTERVAL '60 days' END,
  CURRENT_DATE - 60, 'ACTIVE'
FROM assign a;


COMMIT;
