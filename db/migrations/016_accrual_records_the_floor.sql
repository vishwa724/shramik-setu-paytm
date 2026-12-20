-- 016 — The accrual records the floor it was measured against
--
-- Separate from 015 because a migration runs in one transaction and a function
-- body that references a table created in the same one is a hazard not worth
-- taking for two files.
--
-- The function is otherwise unchanged: same arithmetic, same ledger group, same
-- return. It now also writes one wage_day_assessment row, from values it has
-- already computed, so the register can read what was true on the day instead
-- of recomputing it from a deployment row that has moved on since.
-- Transaction boundaries are owned by scripts/migrate.sh.


CREATE OR REPLACE FUNCTION accrue_wage_for_attendance(
  p_attendance_id uuid, p_work_date date
) RETURNS uuid AS $$
DECLARE
  a            attendance_event;
  d            deployment;
  v_employer   uuid;
  v_state      state_code;
  v_period     text;
  v_daily      bigint;
  v_base       bigint;
  v_ot         bigint;
  v_total      bigint;
  v_min        bigint;
  v_note       text;
  v_wkey       text;
  v_ekey       text;
BEGIN
  SELECT * INTO a FROM attendance_event
   WHERE id = p_attendance_id AND work_date = p_work_date;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ATTENDANCE_NOT_FOUND: %', p_attendance_id
      USING ERRCODE = 'no_data_found';
  END IF;
  IF a.status NOT IN ('PRESENT','HALF_DAY') THEN
    RETURN NULL;  -- nothing accrues
  END IF;

  SELECT * INTO d FROM deployment WHERE id = a.deployment_id;
  SELECT employer_id, state INTO v_employer, v_state FROM site WHERE id = a.site_id;
  v_period := to_char(a.work_date, 'YYYY-MM');

  v_daily := CASE WHEN d.wage_basis = 'MONTHLY' THEN d.rate_paise / 26
                  ELSE d.rate_paise END;
  v_base  := CASE WHEN a.status = 'HALF_DAY' THEN v_daily / 2 ELSE v_daily END;
  -- Overtime at 1.5x the hourly equivalent of an eight-hour day.
  v_ot    := ROUND(a.overtime_hours * (v_daily / 8.0) * 1.5);
  v_total := v_base + v_ot;

  IF v_total <= 0 THEN RETURN NULL; END IF;

  -- The floor notified for THIS work_date, and the notification that set it,
  -- read together so a register can never print one beside the other's figure.
  SELECT r.daily_rate_paise, r.notification_ref INTO v_min, v_note
    FROM minimum_wage_rate r
   WHERE r.state = v_state
     AND r.zone  = d.zone
     AND r.scheduled_employment = d.scheduled_employment
     AND r.skill_grade = d.skill_grade
     AND r.effective_from <= a.work_date
     AND (r.effective_to IS NULL OR r.effective_to > a.work_date)
   ORDER BY r.effective_from DESC
   LIMIT 1;

  -- Written whether or not a rate was found: a day with no notified rate is a
  -- day that could not be assessed, and that is itself worth recording.
  --
  -- Guarded by an existence check rather than ON CONFLICT, which PostgreSQL
  -- refuses on any table carrying an INSERT or UPDATE rule — and the
  -- append-only guard on this table is exactly such a rule. The two cannot be
  -- combined, and the error only appears at run time.
  IF NOT EXISTS (
    SELECT 1 FROM wage_day_assessment
     WHERE attendance_id = a.id AND work_date = a.work_date
  ) THEN
    BEGIN
      INSERT INTO wage_day_assessment
        (attendance_id, deployment_id, site_id, worker_id, work_date, wage_period,
         state, zone, scheduled_employment, skill_grade,
         base_paise, daily_rate_paise, is_half_day,
         min_wage_daily_paise, min_wage_notification)
      VALUES
        (a.id, a.deployment_id, a.site_id, a.worker_id, a.work_date, v_period,
         v_state, d.zone, d.scheduled_employment, d.skill_grade,
         v_base, v_daily, a.status = 'HALF_DAY',
         v_min, v_note);
    EXCEPTION WHEN unique_violation THEN
      -- Two callers can pass the check above before either commits; the loser
      -- then raises here. Contained so it does not abort the caller's
      -- transaction, because the winner's row says the same thing.
      --
      -- This contains the race the guard introduced. It does NOT make repeated
      -- accrual idempotent: post_ledger_group below has no uniqueness on its
      -- source, so a second successful call still posts the money again. That
      -- is older than this migration and is not fixed here.
      NULL;
    END;
  END IF;

  v_wkey := 'W:' || a.worker_id::text || ':E:' || v_employer::text || ':' || v_period;
  v_ekey := 'E:' || v_employer::text || ':S:' || a.site_id::text || ':' || v_period;

  RETURN post_ledger_group(
    jsonb_build_array(
      jsonb_build_object('account_type','EMPLOYER_WAGE_EXPENSE',
                         'account_key', v_ekey,
                         'direction','DR','amount_paise', v_total),
      jsonb_build_object('account_type','WORKER_WAGE_PAYABLE',
                         'account_key', v_wkey,
                         'direction','CR','amount_paise', v_total)
    ),
    'attendance', p_attendance_id, a.work_date,
    a.worker_id, v_employer, v_period, a.marked_by,
    NULL,
    format('%s day, %s h OT', a.status, a.overtime_hours)
  );
END $$ LANGUAGE plpgsql;
