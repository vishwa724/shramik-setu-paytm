-- Invariant suite
--
-- These are the guarantees the business rests on. Each test asserts that a
-- violation is actually IMPOSSIBLE, not merely discouraged. Run with:
--   ./scripts/db.sh reset && ./scripts/db.sh seed && ./scripts/db.sh test

\set ON_ERROR_STOP on
\pset pager off
SET client_min_messages TO WARNING;

-- The fixtures below are dated July 2026, but migration 005 only creates
-- partitions from last month onwards, so the suite broke once the calendar
-- moved past August 2026. Create the fixture month explicitly.
SELECT ensure_attendance_partition(DATE '2026-07-01');

CREATE TEMP TABLE _results (
  n serial, name text, passed boolean, detail text
);

CREATE OR REPLACE FUNCTION _check(p_name text, p_passed boolean, p_detail text DEFAULT '')
RETURNS void AS $$
BEGIN
  INSERT INTO _results (name, passed, detail) VALUES (p_name, p_passed, p_detail);
END $$ LANGUAGE plpgsql;

-- Assert that a statement fails, and that its message matches a pattern.
CREATE OR REPLACE FUNCTION _expect_error(p_name text, p_sql text, p_pattern text)
RETURNS void AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
    PERFORM _check(p_name, false, 'statement SUCCEEDED but should have failed');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ~ p_pattern THEN
      PERFORM _check(p_name, true, left(SQLERRM, 70));
    ELSE
      PERFORM _check(p_name, false, 'wrong error: ' || left(SQLERRM, 70));
    END IF;
  END;
END $$ LANGUAGE plpgsql;

-- ═══════════════════════ fixtures ═══════════════════════

-- Make the suite re-runnable. Guarded: refuses to touch a database whose name
-- does not look like a development or test database, so this can never be
-- pointed at production by accident.
DO $$
DECLARE v_db text := current_database();
BEGIN
  IF v_db !~ '(_dev|_test|_local)$' THEN
    RAISE EXCEPTION
      'REFUSING TO TRUNCATE: database "%" is not a *_dev / *_test / *_local database',
      v_db;
  END IF;

  -- TRUNCATE bypasses the append-only DELETE rules by design. That is
  -- acceptable here and nowhere else.
  TRUNCATE attendance_event, ledger_entry, audit_log, consent_record,
           bank_account, worker_identity, deployment, gang, worker,
           site, project, app_user, organisation
    RESTART IDENTITY CASCADE;
END $$;

DO $$
DECLARE
  v_pe uuid; v_con uuid; v_site uuid; v_gang uuid;
  v_sup uuid; v_w1 uuid; v_w2 uuid; v_dep uuid;
BEGIN
  INSERT INTO organisation (legal_name, org_type, state)
    VALUES ('Meridian Infrastructure Ltd', 'PRINCIPAL_EMPLOYER', 'HR')
    RETURNING id INTO v_pe;
  INSERT INTO organisation (legal_name, org_type, state, parent_id, licence_number)
    VALUES ('Suresh Labour Contractors', 'CONTRACTOR', 'HR', v_pe, 'HR/CL/2026/4471')
    RETURNING id INTO v_con;

  -- ~700m square around a point in Gurugram.
  INSERT INTO site (employer_id, name, district, state, geofence, geofence_buffer_m)
    VALUES (v_pe, 'Sector 62 Tower B', 'Gurugram', 'HR',
            polygon('((77.0800,28.4200),(77.0880,28.4200),(77.0880,28.4270),(77.0800,28.4270))'),
            100)
    RETURNING id INTO v_site;

  INSERT INTO app_user (mobile, full_name, role, organisation_id)
    VALUES ('9810012345', 'Rakesh Yadav', 'SUPERVISOR', v_con)
    RETURNING id INTO v_sup;

  INSERT INTO gang (site_id, contractor_id, name, trade, supervisor_id)
    VALUES (v_site, v_con, 'Shuttering Gang A', 'SHUTTERING', v_sup)
    RETURNING id INTO v_gang;

  INSERT INTO worker (shramik_id, full_name, mobile, date_of_birth, gender,
                      home_district, home_state, eshram_uan, enrolled_by, status)
    VALUES (generate_shramik_id('HR'), 'Ramesh Kumar', '9990011223',
            DATE '1992-03-14', 'M', 'Madhubani', 'BR', '123456789012', v_sup, 'ACTIVE')
    RETURNING id INTO v_w1;

  INSERT INTO worker (shramik_id, full_name, mobile, date_of_birth, gender,
                      home_district, home_state, enrolled_by, status)
    VALUES (generate_shramik_id('HR'), 'Sunil Paswan', '9990011224',
            DATE '1988-07-02', 'M', 'Darbhanga', 'BR', v_sup, 'ACTIVE')
    RETURNING id INTO v_w2;

  -- L2 skilled carpenter at ₹700/day; Haryana zone A L2 floor is ₹509/day.
  INSERT INTO deployment (worker_id, site_id, contractor_id, gang_id, trade,
                          zone, skill_grade, wage_basis, rate_paise, start_date,
                          induction_completed_at)
    VALUES (v_w1, v_site, v_con, v_gang, 'SHUTTERING_CARPENTER',
            'A', 'L2', 'DAILY', 70000, DATE '2026-07-01', now())
    RETURNING id INTO v_dep;

  CREATE TEMP TABLE _fix AS
    SELECT v_pe AS pe, v_con AS con, v_site AS site, v_gang AS gang,
           v_sup AS sup, v_w1 AS w1, v_w2 AS w2, v_dep AS dep;
END $$;

-- ═══════════════ 1. Child-labour hard block ═══════════════

SELECT _expect_error(
  'worker under 18 cannot be enrolled',
  $q$ INSERT INTO worker (shramik_id, full_name, mobile, date_of_birth, gender,
                          home_district, home_state)
      VALUES ('SS-HR-TEST01','Minor Test','9990000001',
              CURRENT_DATE - INTERVAL '16 years','M','Patna','BR') $q$,
  'worker_is_adult');

-- ═══════════════ 2. Minimum wage enforcement ═══════════════

SELECT _expect_error(
  'deployment below notified minimum wage is blocked',
  $q$ INSERT INTO deployment (worker_id, site_id, contractor_id, trade, zone,
                              skill_grade, wage_basis, rate_paise, start_date)
      SELECT w2, site, con, 'HELPER', 'A', 'L0', 'DAILY', 30000, DATE '2026-07-01'
      FROM _fix $q$,
  'MINIMUM_WAGE_BREACH');

SELECT _expect_error(
  'deployment with no notified rate on file is blocked',
  $q$ INSERT INTO deployment (worker_id, site_id, contractor_id, trade, zone,
                              skill_grade, scheduled_employment, wage_basis,
                              rate_paise, start_date)
      SELECT w2, site, con, 'DIVER', 'A', 'L0', 'DEEP_SEA_DIVING', 'DAILY',
             150000, DATE '2026-07-01'
      FROM _fix $q$,
  'MINIMUM_WAGE_UNKNOWN');

DO $$
DECLARE v_min bigint; v_note text;
BEGIN
  SELECT min_wage_at_start_paise, min_wage_notification INTO v_min, v_note
  FROM deployment d JOIN _fix f ON d.id = f.dep;
  PERFORM _check('compliant deployment records the floor and its citation',
                 v_min = 50900 AND v_note IS NOT NULL,
                 format('floor=%s cite=%s', v_min, v_note));
END $$;

-- ═══════════════ 3. Deployment exclusivity ═══════════════

SELECT _expect_error(
  'worker cannot hold two overlapping active deployments',
  $q$ INSERT INTO deployment (worker_id, site_id, contractor_id, trade, zone,
                              skill_grade, wage_basis, rate_paise, start_date)
      SELECT w1, site, con, 'MASON', 'A', 'L2', 'DAILY', 70000, DATE '2026-07-15'
      FROM _fix $q$,
  'deployment_no_concurrent_active');

-- ═══════════════ 4. Attendance ═══════════════

DO $$
DECLARE f record; v_att uuid;
BEGIN
  SELECT * INTO f FROM _fix;

  -- Inside the geo-fence.
  INSERT INTO attendance_event (deployment_id, worker_id, site_id, work_date,
                                status, hours_worked, overtime_hours, marked_by,
                                device_id, captured_at, geo_lon, geo_lat,
                                geo_accuracy_m)
  VALUES (f.dep, f.w1, f.site, DATE '2026-07-06', 'PRESENT', 8, 2, f.sup,
          'dev-abc-001', now(), 77.0840, 28.4235, 12.0)
  RETURNING id INTO v_att;

  PERFORM _check('attendance inside geo-fence carries no anomaly flag',
    (SELECT anomaly_flags = '{}' FROM attendance_event
      WHERE id = v_att AND work_date = DATE '2026-07-06'));

  -- Well outside the fence: flagged, but still recorded.
  INSERT INTO attendance_event (deployment_id, worker_id, site_id, work_date,
                                status, hours_worked, marked_by, device_id,
                                captured_at, geo_lon, geo_lat, geo_accuracy_m)
  VALUES (f.dep, f.w1, f.site, DATE '2026-07-07', 'PRESENT', 8, f.sup,
          'dev-abc-001', now(), 77.2000, 28.6000, 10.0);

  PERFORM _check('attendance outside geo-fence is FLAGGED but still recorded',
    (SELECT 'OUTSIDE_GEOFENCE' = ANY(anomaly_flags) FROM attendance_event
      WHERE deployment_id = f.dep AND work_date = DATE '2026-07-07'),
    'flagged, not blocked — a worker never loses a day to GPS drift');

  -- Backdated sync.
  INSERT INTO attendance_event (deployment_id, worker_id, site_id, work_date,
                                status, hours_worked, marked_by, device_id,
                                captured_at, geo_lon, geo_lat)
  VALUES (f.dep, f.w1, f.site, DATE '2026-07-08', 'PRESENT', 8, f.sup,
          'dev-abc-001', now() - INTERVAL '4 days', 77.0840, 28.4235);

  PERFORM _check('late sync raises BACKDATED',
    (SELECT 'BACKDATED' = ANY(anomaly_flags) FROM attendance_event
      WHERE deployment_id = f.dep AND work_date = DATE '2026-07-08'));
END $$;

SELECT _expect_error(
  'duplicate attendance for one deployment and date is rejected',
  $q$ INSERT INTO attendance_event (deployment_id, worker_id, site_id, work_date,
                                    status, hours_worked, marked_by, device_id,
                                    captured_at)
      SELECT dep, w1, site, DATE '2026-07-06', 'PRESENT', 8, sup, 'dev-x', now()
      FROM _fix $q$,
  'duplicate key|attendance_event_deployment_id_work_date_key');

SELECT _expect_error(
  'a PRESENT day with zero hours is rejected',
  $q$ INSERT INTO attendance_event (deployment_id, worker_id, site_id, work_date,
                                    status, hours_worked, marked_by, device_id,
                                    captured_at)
      SELECT dep, w1, site, DATE '2026-07-09', 'PRESENT', 0, sup, 'dev-x', now()
      FROM _fix $q$,
  'att_present_has_hours');

-- ═══════════════ 5. Ledger: accrual and balance ═══════════════

DO $$
DECLARE f record; v_group uuid; v_att uuid; v_expected bigint;
BEGIN
  SELECT * INTO f FROM _fix;
  SELECT id INTO v_att FROM attendance_event
    WHERE deployment_id = f.dep AND work_date = DATE '2026-07-06';

  v_group := accrue_wage_for_attendance(v_att, DATE '2026-07-06');

  -- ₹700 base + 2h OT at 1.5x of (700/8) = 700 + 262.50 = ₹962.50
  v_expected := 70000 + ROUND(2 * (70000 / 8.0) * 1.5);

  PERFORM _check('attendance accrues a balanced ledger group',
    group_imbalance_paise(v_group) = 0);

  PERFORM _check('accrual computes base plus overtime at 1.5x',
    (SELECT amount_paise FROM ledger_entry
      WHERE entry_group_id = v_group AND account_type = 'WORKER_WAGE_PAYABLE')
    = v_expected,
    format('%s paise = Rs %s', v_expected,
           to_char(v_expected/100.0, 'FM999999990.00')));

  PERFORM _check('accrual writes exactly two legs',
    (SELECT count(*) FROM ledger_entry WHERE entry_group_id = v_group) = 2);
END $$;

SELECT _expect_error(
  'an unbalanced ledger group is rejected',
  $q$ SELECT post_ledger_group(
        jsonb_build_array(
          jsonb_build_object('account_type','EMPLOYER_WAGE_EXPENSE',
                             'account_key','test','direction','DR','amount_paise',10000),
          jsonb_build_object('account_type','WORKER_WAGE_PAYABLE',
                             'account_key','test','direction','CR','amount_paise',9999)),
        'adjustment', gen_random_uuid(), CURRENT_DATE) $q$,
  'LEDGER_UNBALANCED');

SELECT _expect_error(
  'a negative amount is rejected',
  $q$ SELECT post_ledger_group(
        jsonb_build_array(
          jsonb_build_object('account_type','EMPLOYER_WAGE_EXPENSE',
                             'account_key','t','direction','DR','amount_paise',-500),
          jsonb_build_object('account_type','WORKER_WAGE_PAYABLE',
                             'account_key','t','direction','CR','amount_paise',-500)),
        'adjustment', gen_random_uuid(), CURRENT_DATE) $q$,
  'ledger_amount_positive');

-- ═══════════════ 6. Ledger: append-only ═══════════════

DO $$
DECLARE v_before bigint; v_after bigint; v_id bigint;
BEGIN
  SELECT id, amount_paise INTO v_id, v_before
  FROM ledger_entry ORDER BY id LIMIT 1;

  UPDATE ledger_entry SET amount_paise = 1 WHERE id = v_id;
  SELECT amount_paise INTO v_after FROM ledger_entry WHERE id = v_id;
  PERFORM _check('UPDATE on the ledger has no effect',
                 v_after = v_before,
                 format('%s paise unchanged', v_before));

  DELETE FROM ledger_entry WHERE id = v_id;
  PERFORM _check('DELETE on the ledger has no effect',
                 EXISTS (SELECT 1 FROM ledger_entry WHERE id = v_id));
END $$;

-- ═══════════════ 7. Ledger: reversal, not mutation ═══════════════

DO $$
DECLARE f record; v_orig uuid; v_rev uuid; v_net bigint;
BEGIN
  SELECT * INTO f FROM _fix;

  v_orig := post_ledger_group(
    jsonb_build_array(
      jsonb_build_object('account_type','EMPLOYER_WAGE_EXPENSE',
                         'account_key','rev-test','direction','DR','amount_paise',50000),
      jsonb_build_object('account_type','WORKER_WAGE_PAYABLE',
                         'account_key','rev-test','direction','CR','amount_paise',50000)),
    'adjustment', gen_random_uuid(), DATE '2026-07-10',
    f.w1, f.pe, '2026-07');

  v_rev := reverse_ledger_group(v_orig, 'keyed in error', f.sup);

  PERFORM _check('reversal is itself balanced',
                 group_imbalance_paise(v_rev) = 0);

  PERFORM _check('the original entries still exist after reversal',
                 (SELECT count(*) FROM ledger_entry WHERE entry_group_id = v_orig) = 2,
                 'a wrong entry stays visible forever — that is the point');

  PERFORM _check('reversing entries cite what they reverse',
                 (SELECT count(*) FROM ledger_entry
                   WHERE entry_group_id = v_rev AND reverses_id IS NOT NULL) = 2);

  SELECT SUM(CASE WHEN direction='CR' THEN amount_paise ELSE -amount_paise END)
    INTO v_net
  FROM ledger_entry
  WHERE account_key = 'rev-test' AND account_type = 'WORKER_WAGE_PAYABLE';

  PERFORM _check('original and reversal net to zero', v_net = 0);
END $$;

-- ═══════════════ 8. Ledger: hash chain ═══════════════

DO $$
DECLARE v_broken integer;
BEGIN
  SELECT count(*) INTO v_broken FROM verify_ledger_chain();
  PERFORM _check('hash chain is intact across all entries', v_broken = 0,
                 format('%s entries verified',
                        (SELECT count(*) FROM ledger_entry)));
END $$;

-- Tamper detection. The rules block UPDATE, so to prove the chain DETECTS
-- tampering we must disable them — exactly what an attacker with database
-- access would do. The chain must still catch it.
DO $$
DECLARE v_id bigint; v_broken integer;
BEGIN
  SELECT id INTO v_id FROM ledger_entry ORDER BY id LIMIT 1;

  ALTER TABLE ledger_entry DISABLE RULE ledger_no_update;
  UPDATE ledger_entry SET amount_paise = amount_paise + 100000 WHERE id = v_id;
  ALTER TABLE ledger_entry ENABLE RULE ledger_no_update;

  SELECT count(*) INTO v_broken FROM verify_ledger_chain();
  PERFORM _check('tampering is DETECTED once rules are bypassed',
                 v_broken > 0,
                 format('%s broken link(s) reported', v_broken));

  -- Restore, so later assertions see a clean chain.
  ALTER TABLE ledger_entry DISABLE RULE ledger_no_update;
  UPDATE ledger_entry SET amount_paise = amount_paise - 100000 WHERE id = v_id;
  ALTER TABLE ledger_entry ENABLE RULE ledger_no_update;

  SELECT count(*) INTO v_broken FROM verify_ledger_chain();
  PERFORM _check('chain verifies clean again after restoration', v_broken = 0);
END $$;

-- ═══════════════ 9. Consent ═══════════════

DO $$
DECLARE f record;
BEGIN
  SELECT * INTO f FROM _fix;
  INSERT INTO consent_record (worker_id, purpose, notice_version, language,
                              granted_via, artefact_ref)
  VALUES (f.w1, 'EMPLOYMENT', 'v2.1', 'hi-IN', 'SUPERVISOR_APP',
          's3://consent/ramesh-employment-hi.m4a');

  PERFORM _check('employment consent does not imply insurance consent',
                 has_active_consent(f.w1,'EMPLOYMENT')
                 AND NOT has_active_consent(f.w1,'INSURANCE'),
                 'bundled consent is invalid under DPDP — and impossible here');
END $$;

SELECT _expect_error(
  'consent without an artefact is rejected',
  $q$ INSERT INTO consent_record (worker_id, purpose, notice_version, language,
                                  granted_via, artefact_ref)
      SELECT w2, 'EMPLOYMENT', 'v2.1', 'hi-IN', 'SUPERVISOR_APP', '' FROM _fix $q$,
  'consent_artefact_present');

SELECT _expect_error(
  'two active consents for one purpose are rejected',
  $q$ INSERT INTO consent_record (worker_id, purpose, notice_version, language,
                                  granted_via, artefact_ref)
      SELECT w1, 'EMPLOYMENT', 'v2.2', 'hi-IN', 'IVR', 's3://x.m4a' FROM _fix $q$,
  'consent_one_active_per_purpose');

DO $$
DECLARE f record; v_rows integer;
BEGIN
  SELECT * INTO f FROM _fix;
  DELETE FROM consent_record WHERE worker_id = f.w1;
  SELECT count(*) INTO v_rows FROM consent_record WHERE worker_id = f.w1;
  PERFORM _check('consent records cannot be deleted', v_rows = 1,
                 'consent is evidence; it may be revoked, never erased');
END $$;

-- ═══════════════ 10. Identity minimisation ═══════════════

SELECT _expect_error(
  'a full Aadhaar number cannot be stored',
  $q$ INSERT INTO worker_identity (worker_id, doc_type, masked_number)
      SELECT w1, 'AADHAAR_OFFLINE', '123456789012' FROM _fix $q$,
  'identity_masked_is_short');

-- ═══════════════ 11. Bank accounts ═══════════════

DO $$
DECLARE f record;
BEGIN
  SELECT * INTO f FROM _fix;
  INSERT INTO bank_account (worker_id, account_number_enc, masked_account, ifsc,
                            account_holder_name, is_primary)
  VALUES (f.w1, '\x00'::bytea, '7788', 'SBIN0001234', 'RAMESH KUMAR', true);
END $$;

SELECT _expect_error(
  'a worker cannot have two primary bank accounts',
  $q$ INSERT INTO bank_account (worker_id, account_number_enc, masked_account,
                                ifsc, account_holder_name, is_primary)
      SELECT w1, '\x00'::bytea, '9911', 'HDFC0000123', 'RAMESH KUMAR', true
      FROM _fix $q$,
  'bank_one_primary_per_worker');

SELECT _expect_error(
  'a malformed IFSC is rejected',
  $q$ INSERT INTO bank_account (worker_id, account_number_enc, masked_account,
                                ifsc, account_holder_name, is_primary)
      SELECT w2, '\x00'::bytea, '1234', 'BADIFSC', 'SUNIL PASWAN', true
      FROM _fix $q$,
  'bank_ifsc_format');

-- ═══════════════ 12. Derived balances ═══════════════

DO $$
DECLARE f record; v_net bigint;
BEGIN
  SELECT * INTO f FROM _fix;
  SELECT net_payable_paise INTO v_net
  FROM worker_wage_balance
  WHERE worker_id = f.w1 AND wage_period = '2026-07'
    AND employer_id = f.pe;
  PERFORM _check('worker balance is derived from entries',
                 v_net IS NOT NULL,
                 format('net payable Rs %s',
                        to_char(COALESCE(v_net,0)/100.0, 'FM999999990.00')));
END $$;

-- ═══════════════════════ report ═══════════════════════

\echo ''
\echo '════════════════════════════════════════════════════════════════════════'
\echo '  SHRAMIK SETU OS — LEDGER & DOMAIN INVARIANTS'
\echo '════════════════════════════════════════════════════════════════════════'

SELECT
  lpad(n::text, 3) AS "#",
  CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS result,
  name AS invariant,
  detail
FROM _results ORDER BY n;

\echo ''
SELECT
  count(*) FILTER (WHERE passed)       AS passed,
  count(*) FILTER (WHERE NOT passed)   AS failed,
  count(*)                             AS total
FROM _results;

DO $$
DECLARE v_failed integer;
BEGIN
  SELECT count(*) INTO v_failed FROM _results WHERE NOT passed;
  IF v_failed > 0 THEN
    RAISE EXCEPTION 'INVARIANT SUITE FAILED: % of % checks did not pass',
      v_failed, (SELECT count(*) FROM _results);
  END IF;
  RAISE NOTICE 'All % invariants hold.', (SELECT count(*) FROM _results);
END $$;
