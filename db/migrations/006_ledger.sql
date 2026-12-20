-- 006 — The wage ledger
--
-- This is the crown jewel. Everything else is a projection of it. If the
-- ledger is correct, the business is recoverable from it alone.
--
-- Six rules, all enforced by the database rather than by convention:
--
--   1. DOUBLE ENTRY      every event produces balanced debits and credits
--   2. APPEND ONLY       no UPDATE, no DELETE — rules AND revoked grants
--   3. REVERSALS         a wrong entry is reversed, never edited; the wrong
--                        entry remains visible forever
--   4. HASH CHAIN        each entry hashes the previous; tampering is
--                        detectable by a nightly verification job
--   5. SOURCED           every entry cites the event that produced it
--   6. DERIVED BALANCES  balances are computed, never stored as mutable state
--
-- Money is ALWAYS integer paise (bigint). Never float. Never numeric for
-- arithmetic. This is the single most common cause of financial data
-- corruption in Indian fintech and it is entirely avoidable.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TABLE ledger_entry (
  id             bigserial PRIMARY KEY,

  -- Groups the balanced set of entries produced by one event.
  entry_group_id uuid NOT NULL,

  account_type   ledger_account NOT NULL,
  -- Composite key, e.g. 'W:<worker>:E:<employer>:2026-08'
  account_key    text NOT NULL,

  direction      ledger_direction NOT NULL,
  amount_paise   bigint NOT NULL,
  currency       char(3) NOT NULL DEFAULT 'INR',

  source_type    ledger_source NOT NULL,
  source_id      uuid NOT NULL,

  -- Set on a reversing entry; points at the entry being reversed.
  reverses_id    bigint REFERENCES ledger_entry(id),
  reason_code    text,
  memo           text,

  worker_id      uuid REFERENCES worker(id),
  employer_id    uuid REFERENCES organisation(id),
  wage_period    text,                      -- 'YYYY-MM' or 'YYYY-MM-A'

  effective_date date NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES app_user(id),

  prev_hash      bytea NOT NULL,
  entry_hash     bytea NOT NULL,

  CONSTRAINT ledger_amount_positive CHECK (amount_paise > 0),
  CONSTRAINT ledger_currency_inr    CHECK (currency = 'INR'),
  CONSTRAINT ledger_period_format
    CHECK (wage_period IS NULL OR wage_period ~ '^[0-9]{4}-[0-9]{2}(-[AB])?$')
);

CREATE INDEX ON ledger_entry (entry_group_id);
CREATE INDEX ON ledger_entry (account_type, account_key, effective_date);
CREATE INDEX ON ledger_entry (worker_id, wage_period);
CREATE INDEX ON ledger_entry (employer_id, effective_date);
CREATE INDEX ON ledger_entry (source_type, source_id);
CREATE INDEX ON ledger_entry (reverses_id) WHERE reverses_id IS NOT NULL;

COMMENT ON TABLE ledger_entry IS
  'Append-only double-entry ledger. Hash-chained. The system of record.';
COMMENT ON COLUMN ledger_entry.amount_paise IS
  'Integer paise, always positive. Direction carries the sign.';

-- ────────────────────── RULE 2: append only ──────────────────────
-- Belt and braces: rules make UPDATE/DELETE silently no-op even for a
-- superuser who bypasses grants, and grants are revoked from the app role
-- in 008_roles.sql. Someone will eventually try both.

CREATE RULE ledger_no_update AS ON UPDATE TO ledger_entry DO INSTEAD NOTHING;
CREATE RULE ledger_no_delete AS ON DELETE TO ledger_entry DO INSTEAD NOTHING;

-- ────────────────────── RULE 4: hash chain ──────────────────────

CREATE OR REPLACE FUNCTION ledger_canonical_payload(e ledger_entry)
RETURNS text AS $$
  -- Canonical, order-stable serialisation. Any change to a covered field
  -- alters the hash and breaks the chain.
  SELECT concat_ws('|',
    e.entry_group_id::text,
    e.account_type::text,
    e.account_key,
    e.direction::text,
    e.amount_paise::text,
    e.currency,
    e.source_type::text,
    e.source_id::text,
    coalesce(e.reverses_id::text, ''),
    coalesce(e.reason_code, ''),
    coalesce(e.worker_id::text, ''),
    coalesce(e.employer_id::text, ''),
    coalesce(e.wage_period, ''),
    e.effective_date::text
  );
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION ledger_assign_hash() RETURNS trigger AS $$
DECLARE
  v_prev bytea;
BEGIN
  -- Serialise chain extension. At ~17 entries/sec (Year 7 average) this is
  -- comfortable; see docs/adr/0003-ledger-hash-chain.md for the sharded
  -- design should sustained write rates ever demand it.
  PERFORM pg_advisory_xact_lock(hashtext('ledger_chain'));

  SELECT entry_hash INTO v_prev
  FROM ledger_entry ORDER BY id DESC LIMIT 1;

  NEW.prev_hash  := COALESCE(v_prev, sha256('shramik-setu-genesis'::bytea));
  NEW.entry_hash := sha256(NEW.prev_hash || ledger_canonical_payload(NEW)::bytea);
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_hash BEFORE INSERT ON ledger_entry
  FOR EACH ROW EXECUTE FUNCTION ledger_assign_hash();

-- Nightly verification. Returns offending rows; empty result means intact.
CREATE OR REPLACE FUNCTION verify_ledger_chain(p_from bigint DEFAULT 0)
RETURNS TABLE (entry_id bigint, problem text) AS $$
DECLARE
  r ledger_entry;
  v_expected_prev bytea;
  v_expected_hash bytea;
BEGIN
  SELECT COALESCE(
    (SELECT entry_hash FROM ledger_entry WHERE id < p_from ORDER BY id DESC LIMIT 1),
    sha256('shramik-setu-genesis'::bytea))
  INTO v_expected_prev;

  FOR r IN SELECT * FROM ledger_entry WHERE id >= p_from ORDER BY id LOOP
    IF r.prev_hash IS DISTINCT FROM v_expected_prev THEN
      entry_id := r.id; problem := 'PREV_HASH_MISMATCH'; RETURN NEXT;
    END IF;
    v_expected_hash := sha256(r.prev_hash || ledger_canonical_payload(r)::bytea);
    IF r.entry_hash IS DISTINCT FROM v_expected_hash THEN
      entry_id := r.id; problem := 'ENTRY_HASH_MISMATCH'; RETURN NEXT;
    END IF;
    v_expected_prev := r.entry_hash;
  END LOOP;
END $$ LANGUAGE plpgsql STABLE;

-- ────────────────────── RULE 1: double entry ──────────────────────

CREATE OR REPLACE FUNCTION group_imbalance_paise(p_group uuid)
RETURNS bigint AS $$
  SELECT COALESCE(SUM(CASE WHEN direction = 'DR' THEN amount_paise
                           ELSE -amount_paise END), 0)
  FROM ledger_entry WHERE entry_group_id = p_group;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION assert_group_balanced(p_group uuid)
RETURNS void AS $$
DECLARE v_delta bigint;
BEGIN
  v_delta := group_imbalance_paise(p_group);
  IF v_delta <> 0 THEN
    RAISE EXCEPTION
      'LEDGER_UNBALANCED: group % is out by % paise', p_group, v_delta
      USING ERRCODE = 'check_violation';
  END IF;
END $$ LANGUAGE plpgsql;

-- Deferred constraint trigger: balance is asserted at COMMIT, so the
-- individual INSERTs of a balanced set may be written in any order.
CREATE OR REPLACE FUNCTION ledger_check_group_balanced() RETURNS trigger AS $$
BEGIN
  PERFORM assert_group_balanced(NEW.entry_group_id);
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER ledger_group_balanced
  AFTER INSERT ON ledger_entry
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_check_group_balanced();

COMMENT ON TRIGGER ledger_group_balanced ON ledger_entry IS
  'Deferred to COMMIT so a balanced set can be inserted row by row.';

-- ────────────────────── posting API ──────────────────────
-- The ONLY supported way to write to the ledger. Takes a JSONB array of
-- legs, writes them as one group, and asserts balance immediately.

CREATE OR REPLACE FUNCTION post_ledger_group(
  p_legs        jsonb,      -- [{account_type, account_key, direction, amount_paise, ...}]
  p_source_type ledger_source,
  p_source_id   uuid,
  p_effective   date,
  p_worker_id   uuid DEFAULT NULL,
  p_employer_id uuid DEFAULT NULL,
  p_wage_period text DEFAULT NULL,
  p_created_by  uuid DEFAULT NULL,
  p_reason_code text DEFAULT NULL,
  p_memo        text DEFAULT NULL
) RETURNS uuid AS $$
DECLARE
  v_group uuid := gen_random_uuid();
  v_leg   jsonb;
  v_count integer := 0;
BEGIN
  IF jsonb_typeof(p_legs) <> 'array' OR jsonb_array_length(p_legs) < 2 THEN
    RAISE EXCEPTION 'LEDGER_INVALID: a group needs at least two legs'
      USING ERRCODE = 'check_violation';
  END IF;

  FOR v_leg IN SELECT * FROM jsonb_array_elements(p_legs) LOOP
    INSERT INTO ledger_entry (
      entry_group_id, account_type, account_key, direction, amount_paise,
      source_type, source_id, reverses_id, reason_code, memo,
      worker_id, employer_id, wage_period, effective_date, created_by
    ) VALUES (
      v_group,
      (v_leg->>'account_type')::ledger_account,
      v_leg->>'account_key',
      (v_leg->>'direction')::ledger_direction,
      (v_leg->>'amount_paise')::bigint,
      p_source_type, p_source_id,
      NULLIF(v_leg->>'reverses_id','')::bigint,
      COALESCE(v_leg->>'reason_code', p_reason_code),
      COALESCE(v_leg->>'memo', p_memo),
      COALESCE(NULLIF(v_leg->>'worker_id','')::uuid, p_worker_id),
      COALESCE(NULLIF(v_leg->>'employer_id','')::uuid, p_employer_id),
      COALESCE(v_leg->>'wage_period', p_wage_period),
      p_effective, p_created_by
    );
    v_count := v_count + 1;
  END LOOP;

  PERFORM assert_group_balanced(v_group);
  RETURN v_group;
END $$ LANGUAGE plpgsql;

-- ────────────────────── RULE 3: reversal ──────────────────────
-- Corrections never mutate. This writes the mirror image of an existing
-- group; the original stays visible permanently.

CREATE OR REPLACE FUNCTION reverse_ledger_group(
  p_group uuid, p_reason text, p_created_by uuid DEFAULT NULL
) RETURNS uuid AS $$
DECLARE
  v_new uuid := gen_random_uuid();
  r ledger_entry;
  v_n integer := 0;
BEGIN
  FOR r IN SELECT * FROM ledger_entry WHERE entry_group_id = p_group ORDER BY id LOOP
    INSERT INTO ledger_entry (
      entry_group_id, account_type, account_key, direction, amount_paise,
      source_type, source_id, reverses_id, reason_code, memo,
      worker_id, employer_id, wage_period, effective_date, created_by
    ) VALUES (
      v_new, r.account_type, r.account_key,
      CASE r.direction WHEN 'DR' THEN 'CR' ELSE 'DR' END::ledger_direction,
      r.amount_paise,
      'reversal', r.source_id, r.id, p_reason,
      'Reversal of entry ' || r.id,
      r.worker_id, r.employer_id, r.wage_period, r.effective_date, p_created_by
    );
    v_n := v_n + 1;
  END LOOP;

  IF v_n = 0 THEN
    RAISE EXCEPTION 'LEDGER_NOT_FOUND: no entries in group %', p_group
      USING ERRCODE = 'no_data_found';
  END IF;

  PERFORM assert_group_balanced(v_new);
  RETURN v_new;
END $$ LANGUAGE plpgsql;

-- ────────────────────── RULE 6: derived balances ──────────────────────

CREATE OR REPLACE VIEW worker_wage_balance AS
SELECT
  worker_id,
  employer_id,
  wage_period,
  SUM(CASE WHEN account_type = 'WORKER_WAGE_PAYABLE' AND direction = 'CR'
           THEN amount_paise ELSE 0 END)                       AS gross_earned_paise,
  SUM(CASE WHEN account_type = 'WORKER_WAGE_PAYABLE' AND direction = 'DR'
           THEN amount_paise ELSE 0 END)                       AS settled_paise,
  SUM(CASE WHEN account_type = 'WORKER_DEDUCTION' AND direction = 'DR'
           THEN amount_paise ELSE 0 END)                       AS deductions_paise,
  SUM(CASE WHEN account_type = 'WORKER_ADVANCE_RECEIVABLE'
           THEN CASE WHEN direction = 'DR' THEN amount_paise
                     ELSE -amount_paise END ELSE 0 END)        AS advance_outstanding_paise,
  SUM(CASE WHEN account_type = 'WORKER_WAGE_PAYABLE'
           THEN CASE WHEN direction = 'CR' THEN amount_paise
                     ELSE -amount_paise END ELSE 0 END)        AS net_payable_paise
FROM ledger_entry
WHERE worker_id IS NOT NULL
GROUP BY worker_id, employer_id, wage_period;

COMMENT ON VIEW worker_wage_balance IS
  'Derived from entries. Never stored. Always reconstructible.';

-- Convenience: post a day's wage accrual from an attendance event.
CREATE OR REPLACE FUNCTION accrue_wage_for_attendance(
  p_attendance_id uuid, p_work_date date
) RETURNS uuid AS $$
DECLARE
  a            attendance_event;
  d            deployment;
  v_employer   uuid;
  v_period     text;
  v_daily      bigint;
  v_base       bigint;
  v_ot         bigint;
  v_total      bigint;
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
  SELECT employer_id INTO v_employer FROM site WHERE id = a.site_id;
  v_period := to_char(a.work_date, 'YYYY-MM');

  v_daily := CASE WHEN d.wage_basis = 'MONTHLY' THEN d.rate_paise / 26
                  ELSE d.rate_paise END;
  v_base  := CASE WHEN a.status = 'HALF_DAY' THEN v_daily / 2 ELSE v_daily END;
  -- Overtime at 1.5x the hourly equivalent of an eight-hour day.
  v_ot    := ROUND(a.overtime_hours * (v_daily / 8.0) * 1.5);
  v_total := v_base + v_ot;

  IF v_total <= 0 THEN RETURN NULL; END IF;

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
