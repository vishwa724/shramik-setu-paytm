-- 004 — Minimum wage engine, rate cards, deployments
--
-- The minimum-wage engine is the highest-value compliance component and the
-- hardest to get right: rates vary by state, scheduled employment, skill
-- category and zone, and revise twice yearly with VDA. Rates are DATA,
-- effective-dated and citable — never constants in code.
--
-- The floor check is a HARD BLOCK. The product's central promise is that a
-- worker is not paid below the notified minimum; it must be structurally
-- impossible to bypass, not a warning someone can dismiss.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TABLE minimum_wage_rate (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state             state_code NOT NULL,
  -- Many states divide into zones (e.g. Haryana A/B/C) with different rates.
  zone              text NOT NULL DEFAULT 'DEFAULT',
  -- "Scheduled employment" in the language of the Code on Wages.
  scheduled_employment text NOT NULL,
  skill_grade       skill_grade NOT NULL,

  daily_rate_paise  bigint NOT NULL,
  monthly_rate_paise bigint,

  effective_from    date NOT NULL,
  effective_to      date,

  -- Citation. An inspector will ask which notification this comes from, and
  -- being able to answer instantly is worth more than the figure itself.
  notification_ref  text NOT NULL,
  notification_date date,
  source_url        text,

  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT minwage_positive CHECK (daily_rate_paise > 0),
  CONSTRAINT minwage_period   CHECK (effective_to IS NULL OR effective_to > effective_from)
);

-- No overlapping validity for the same (state, zone, employment, grade).
-- daterange with '[)' semantics; btree_gist supplies equality operators.
ALTER TABLE minimum_wage_rate
  ADD CONSTRAINT minwage_no_overlap EXCLUDE USING gist (
    state WITH =, zone WITH =, scheduled_employment WITH =,
    skill_grade WITH =,
    daterange(effective_from, effective_to, '[)') WITH &&
  );

CREATE INDEX ON minimum_wage_rate (state, scheduled_employment, skill_grade, effective_from DESC);

COMMENT ON TABLE minimum_wage_rate IS
  'Effective-dated statutory minimum wages. A curated, cited rates database is '
  'itself a defensible asset — no competitor maintains one properly.';

-- Look up the notified minimum for a given context and date.
CREATE OR REPLACE FUNCTION notified_minimum_daily_paise(
  p_state state_code,
  p_zone  text,
  p_employment text,
  p_grade skill_grade,
  p_on    date
) RETURNS bigint AS $$
  SELECT daily_rate_paise
  FROM minimum_wage_rate
  WHERE state = p_state
    AND zone  = p_zone
    AND scheduled_employment = p_employment
    AND skill_grade = p_grade
    AND effective_from <= p_on
    AND (effective_to IS NULL OR effective_to > p_on)
  ORDER BY effective_from DESC
  LIMIT 1;
$$ LANGUAGE sql STABLE;

-- ─────────────────────────── deployment ───────────────────────────

CREATE TABLE deployment (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id      uuid NOT NULL REFERENCES worker(id) ON DELETE RESTRICT,
  site_id        uuid NOT NULL REFERENCES site(id),
  contractor_id  uuid NOT NULL REFERENCES organisation(id),
  gang_id        uuid REFERENCES gang(id),

  trade          text NOT NULL,
  scheduled_employment text NOT NULL DEFAULT 'CONSTRUCTION',
  zone           text NOT NULL DEFAULT 'DEFAULT',
  skill_grade    skill_grade NOT NULL DEFAULT 'L0',

  wage_basis     wage_basis NOT NULL DEFAULT 'DAILY',
  rate_paise     bigint NOT NULL,

  -- Snapshot of the floor that applied when this deployment was created,
  -- with its citation. Evidence, retained even if the rate later changes.
  min_wage_at_start_paise bigint,
  min_wage_notification   text,

  -- Statutory requirement under the OSH Code; also the first document asked
  -- for after an accident.
  induction_completed_at  timestamptz,
  appointment_letter_ref  text,

  start_date     date NOT NULL,
  end_date       date,
  status         deployment_status NOT NULL DEFAULT 'ACTIVE',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT deployment_rate_positive CHECK (rate_paise > 0),
  CONSTRAINT deployment_dates CHECK (end_date IS NULL OR end_date >= start_date)
);

CREATE INDEX ON deployment (site_id, status);
CREATE INDEX ON deployment (worker_id, start_date DESC);
CREATE INDEX ON deployment (contractor_id, status);

-- A worker cannot hold two ACTIVE deployments over the same dates.
-- Prevents the same person being marked present at two sites.
ALTER TABLE deployment
  ADD CONSTRAINT deployment_no_concurrent_active EXCLUDE USING gist (
    worker_id WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  ) WHERE (status = 'ACTIVE');

CREATE TRIGGER deployment_touch BEFORE UPDATE ON deployment
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ─── HARD BLOCK: agreed rate may not fall below the notified minimum ───

CREATE OR REPLACE FUNCTION enforce_minimum_wage() RETURNS trigger AS $$
DECLARE
  v_state state_code;
  v_min   bigint;
  v_note  text;
  v_daily bigint;
BEGIN
  SELECT s.state INTO v_state FROM site s WHERE s.id = NEW.site_id;

  SELECT daily_rate_paise, notification_ref INTO v_min, v_note
  FROM minimum_wage_rate
  WHERE state = v_state
    AND zone = NEW.zone
    AND scheduled_employment = NEW.scheduled_employment
    AND skill_grade = NEW.skill_grade
    AND effective_from <= NEW.start_date
    AND (effective_to IS NULL OR effective_to > NEW.start_date)
  ORDER BY effective_from DESC
  LIMIT 1;

  IF v_min IS NULL THEN
    RAISE EXCEPTION
      'MINIMUM_WAGE_UNKNOWN: no notified rate for state=% zone=% employment=% grade=% on %',
      v_state, NEW.zone, NEW.scheduled_employment, NEW.skill_grade, NEW.start_date
      USING ERRCODE = 'check_violation';
  END IF;

  -- Normalise a monthly rate to a daily equivalent (26 working days is the
  -- conventional divisor in Indian wage practice).
  v_daily := CASE WHEN NEW.wage_basis = 'MONTHLY'
                  THEN NEW.rate_paise / 26
                  ELSE NEW.rate_paise END;

  IF v_daily < v_min THEN
    -- PL/pgSQL's % is a substitution marker, NOT printf. Format the rupee
    -- amounts explicitly; this message reaches a compliance manager.
    RAISE EXCEPTION
      'MINIMUM_WAGE_BREACH: agreed Rs %/day is below the notified minimum of Rs %/day (%)',
      to_char(v_daily / 100.0, 'FM999999990.00'),
      to_char(v_min   / 100.0, 'FM999999990.00'),
      v_note
      USING ERRCODE = 'check_violation';
  END IF;

  NEW.min_wage_at_start_paise := v_min;
  NEW.min_wage_notification   := v_note;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER deployment_min_wage
  BEFORE INSERT OR UPDATE OF rate_paise, skill_grade, wage_basis, zone
  ON deployment
  FOR EACH ROW EXECUTE FUNCTION enforce_minimum_wage();

COMMENT ON FUNCTION enforce_minimum_wage() IS
  'Hard block, not a warning. The promise that a worker is not paid below the '
  'notified minimum must be impossible to bypass.';
