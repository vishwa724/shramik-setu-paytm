-- Accrue wages for every worked day.
--
-- The ledger is append-only by database rule, so this is written to be safe to
-- re-run: it skips any attendance event already carrying a ledger entry rather
-- than posting a second one. A demo reset must never rewrite financial
-- history, because in production it could not.
--
-- Wages are NOT computed here. accrue_wage_for_attendance derives the amount
-- from the deployment's rate and the hours actually worked, and posts a
-- balanced double-entry group whose hash chains onto the previous entry. That
-- separation is the whole argument: the register is derived from the ledger,
-- and the ledger cannot be edited afterwards.

BEGIN;

DO $$
DECLARE
  r          record;
  v_posted   integer := 0;
  v_skipped  integer := 0;
BEGIN
  FOR r IN
    SELECT a.id, a.work_date
      FROM attendance_event a
      JOIN worker w ON w.id = a.worker_id
     WHERE w.shramik_id LIKE 'SSD-%'
       AND a.status IN ('PRESENT', 'HALF_DAY')
       AND NOT EXISTS (
             SELECT 1 FROM ledger_entry le
              WHERE le.source_type = 'attendance' AND le.source_id = a.id)
     ORDER BY a.work_date, a.id
  LOOP
    PERFORM accrue_wage_for_attendance(r.id, r.work_date);
    v_posted := v_posted + 1;
  END LOOP;

  SELECT count(*) INTO v_skipped
    FROM attendance_event a JOIN worker w ON w.id = a.worker_id
   WHERE w.shramik_id LIKE 'SSD-%' AND a.status IN ('PRESENT','HALF_DAY')
     AND EXISTS (SELECT 1 FROM ledger_entry le
                  WHERE le.source_type='attendance' AND le.source_id = a.id);

  RAISE NOTICE 'accrued % wage postings (% already present)', v_posted, v_skipped - v_posted;
END $$;

COMMIT;
