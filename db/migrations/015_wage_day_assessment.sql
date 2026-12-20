-- 015 — What a day actually earned, and the floor that governed it
--
-- Minimum-wage compliance was asked once a month, of a blended average, against
-- a floor frozen when the engagement began. Two attempts to fix that in the
-- register alone were refused at audit, and the second refusal gave the reason
-- this migration exists.
--
-- Everything the question needs is true only at the moment the day is posted:
--
--   * The rate in force THAT DAY. deployment.rate_paise is live and carries no
--     history, so a rate raised later in the month — which pays no arrears,
--     because the accrual is already immutable — made a check against it
--     certify the earlier, genuinely underpaid days as compliant. A statutory
--     register would have cleared an uncured underpayment.
--
--   * The base, separated from overtime. Overtime sat in the numerator while
--     only days sat in the denominator, so enough of it lifted the average over
--     the floor and hid an unlawful basic rate.
--
--   * The floor notified for THAT work_date, with the notification that set it.
--     Looked up later, a revision gazetted ahead of its effective date condemns
--     days already lawfully worked.
--
-- So the answer is recorded when the day is posted, beside the accrual it
-- belongs to, and never recomputed. Append-only, like the ledger it mirrors.
--
-- What this table does NOT yet have is a correction model. attendance_event is
-- unique on (deployment_id, work_date), so "a correction is simply a new
-- attendance event" is not available, and a ledger reversal of a day's accrual
-- does not reach the assessment that judged it. Until that is designed, an
-- assessment states what was recorded on the day and nothing about what
-- happened to it afterwards.
--
-- Deductions are deliberately absent. The minimum governs the wage RATE for
-- normal hours; whether a deduction was itself lawful is a different question
-- with its own statutory cap, and subtracting it was accusing employers who
-- had paid correctly.
-- Transaction boundaries are owned by scripts/migrate.sh.


CREATE TABLE wage_day_assessment (
  -- One assessment per attendance event, which is what makes it a day.
  --
  -- attendance_event is partitioned by work_date, so its key is (id, work_date)
  -- and the reference has to carry both. That also makes the pair the natural
  -- primary key here.
  attendance_id         uuid NOT NULL,
  work_date             date NOT NULL,
  deployment_id         uuid NOT NULL REFERENCES deployment(id),
  site_id               uuid NOT NULL REFERENCES site(id),
  worker_id             uuid NOT NULL REFERENCES worker(id),
  wage_period           text NOT NULL,

  -- The classification that selects a floor, as it stood on the day.
  --
  -- Freezing the rate alone was not enough. The floor is chosen by state,
  -- zone, scheduled employment and skill grade, and all four were still being
  -- read from the live rows at query time -- so a grade promotion, a zone
  -- correction or a site moved between states reached backwards and changed
  -- which floor applied to days already worked. Same defect as the rate, one
  -- layer in.
  state                 state_code NOT NULL,
  zone                  text NOT NULL,
  scheduled_employment  text NOT NULL,
  skill_grade           skill_grade NOT NULL,

  -- What the day earned before overtime, at the rate in force when it posted.
  base_paise            bigint NOT NULL CHECK (base_paise >= 0),
  -- Half a day is still paid at the daily rate; the rate is what the minimum
  -- governs, so it is recorded alongside the base actually earned.
  daily_rate_paise      bigint NOT NULL CHECK (daily_rate_paise >= 0),
  is_half_day           boolean NOT NULL,

  -- NULL when no rate was notified for this context on this date. That is not
  -- compliance and not a breach: it is a day that could not be assessed, and
  -- the register says so rather than counting it as passed.
  min_wage_daily_paise  bigint,
  min_wage_notification text,

  assessed_at           timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT wage_assessment_period_format
    CHECK (wage_period ~ '^[0-9]{4}-[0-9]{2}$'),

  PRIMARY KEY (attendance_id, work_date),
  FOREIGN KEY (attendance_id, work_date)
    REFERENCES attendance_event (id, work_date) ON DELETE RESTRICT
);

CREATE INDEX ON wage_day_assessment (site_id, wage_period);
CREATE INDEX ON wage_day_assessment (deployment_id, work_date);

COMMENT ON TABLE wage_day_assessment IS
  'What a day accrued and the classification that governed it, recorded when '
  'the day posted. Evidence about the ACCRUAL RATE, not about payment: the '
  'ledger credits WORKER_WAGE_PAYABLE, and nothing here establishes that the '
  'worker was paid.';

-- The FK below references a partitioned table. PostgreSQL refuses to DETACH a
-- partition whose rows are still referenced, so the 24-month cold-archive
-- strategy in 005 cannot detach a populated attendance partition while
-- assessments point into it. Preserving or restructuring those references is
-- part of that archive design and is not solved here.

COMMENT ON COLUMN wage_day_assessment.min_wage_daily_paise IS
  'NULL means no rate was notified for this state, zone, employment and grade '
  'on this date. Such a day is reported as unassessed, never as compliant.';

-- Evidence, like the ledger. Corrections are new rows, not edits.
CREATE RULE wage_assessment_no_update AS ON UPDATE TO wage_day_assessment DO INSTEAD NOTHING;
CREATE RULE wage_assessment_no_delete AS ON DELETE TO wage_day_assessment DO INSTEAD NOTHING;
