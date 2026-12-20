-- 017 — Earned-wage advances through a regulated lender (Paytm prototype)
--
-- The platform never lends and never holds money. A lender (in the prototype,
-- a MOCK lender sandbox) lends to the worker against wages already earned;
-- the platform supplies the record, the offer and the evidence.
--
-- Rules this migration makes structural:
--
--   1. An offer is a stored decision: the eligible base, the model's output,
--      its reasons and the exact features it saw. Nobody can later argue
--      about why a limit was what it was.
--   2. Playing the Key Fact Statement and accepting the advance are separate,
--      recorded steps. An advance cannot exist without both.
--   3. One advance per offer (idempotency), and at most one open advance per
--      worker.
--   4. Repayment is from the worker's own bank account by Autopay after the
--      wage credit. It is never a deduction from wages: no WORKER_DEDUCTION
--      leg is ever written for an advance.
--   5. Every movement the lender or UPI rail reports is kept as an event, so
--      the lender's dashboard metric is computed from events and ledger
--      postings, never stored.

-- Voice consent: the worker hears the notice and confirms in their own voice.
-- (Usable from the next transaction; nothing below uses it.)
ALTER TYPE consent_channel ADD VALUE IF NOT EXISTS 'VOICE';

CREATE TABLE advance_offer (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id       uuid NOT NULL REFERENCES worker(id),
  employer_id     uuid REFERENCES organisation(id),
  wage_period     text NOT NULL,
  as_of           date NOT NULL,
  eligible_paise  bigint NOT NULL CHECK (eligible_paise >= 0),
  outstanding_paise bigint NOT NULL CHECK (outstanding_paise >= 0),
  ceiling_paise   bigint NOT NULL CHECK (ceiling_paise >= 0),
  limit_paise     bigint NOT NULL CHECK (limit_paise >= 0),
  decision        text NOT NULL CHECK (decision IN ('OFFER','DECLINE')),
  p_on_time       numeric(6,4) NOT NULL,
  reasons         jsonb NOT NULL DEFAULT '[]',
  features        jsonb NOT NULL,
  model_version   text NOT NULL,
  lender_code     text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  -- Rule: the limit never exceeds the policy ceiling (50% of eligible,
  -- less what is already outstanding). The model can only lower it.
  CONSTRAINT offer_within_ceiling CHECK (limit_paise <= ceiling_paise),
  CONSTRAINT offer_ceiling_is_policy
    CHECK (ceiling_paise <= GREATEST(eligible_paise / 2 - outstanding_paise, 0)),
  CONSTRAINT offer_decline_is_zero CHECK (decision = 'OFFER' OR limit_paise = 0)
);
CREATE INDEX ON advance_offer (worker_id, created_at DESC);

-- The KFS as it was played: fixed text rendered by the server, never by the
-- language model. The hash pins exactly what the worker heard.
CREATE TABLE kfs_playback (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id      uuid NOT NULL REFERENCES advance_offer(id),
  worker_id     uuid NOT NULL REFERENCES worker(id),
  amount_paise  bigint NOT NULL CHECK (amount_paise > 0),
  fee_paise     bigint NOT NULL CHECK (fee_paise >= 0),
  kfs_version   text NOT NULL,
  language      text NOT NULL,
  text_sha256   text NOT NULL,
  -- Kept so the worker can read it again in the app at any time.
  text          text NOT NULL,
  channel       text NOT NULL,
  played_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON kfs_playback (offer_id);

CREATE TABLE advance (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id           uuid NOT NULL UNIQUE REFERENCES advance_offer(id),
  kfs_playback_id    uuid NOT NULL REFERENCES kfs_playback(id),
  consent_id         uuid NOT NULL REFERENCES consent_record(id),
  worker_id          uuid NOT NULL REFERENCES worker(id),
  employer_id        uuid REFERENCES organisation(id),
  wage_period        text NOT NULL,
  lender_code        text NOT NULL,
  principal_paise    bigint NOT NULL CHECK (principal_paise > 0),
  fee_paise          bigint NOT NULL CHECK (fee_paise >= 0),
  -- The worker's own words accepting, as heard or typed, hashed.
  acceptance_channel text NOT NULL,
  acceptance_sha256  text NOT NULL,
  status             text NOT NULL DEFAULT 'ACCEPTED'
                     CHECK (status IN ('ACCEPTED','DISBURSED','REPAID','OVERDUE','FAILED','CANCELLED')),
  lender_loan_ref    text,
  mandate_ref        text,
  due_date           date NOT NULL,
  disbursed_at       timestamptz,
  repaid_at          timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
-- At most one open advance per worker.
CREATE UNIQUE INDEX advance_one_open_per_worker
  ON advance (worker_id) WHERE status IN ('ACCEPTED','DISBURSED','OVERDUE');

-- What the MOCK lender and UPI rail report. Append-only, like the ledger.
CREATE TABLE rail_event (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN (
                 'LENDER_DISBURSED','AUTOPAY_MANDATE_ACTIVE','WAGE_CREDITED',
                 'AUTOPAY_DEBITED','AUTOPAY_FAILED','WORKER_RETURNED')),
  advance_id   uuid REFERENCES advance(id),
  wage_period  text,
  worker_id    uuid NOT NULL REFERENCES worker(id),
  amount_paise bigint NOT NULL CHECK (amount_paise >= 0),
  rail_ref     text NOT NULL UNIQUE,
  occurred_on  date NOT NULL,
  payload      jsonb NOT NULL DEFAULT '{}',
  mock         boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE RULE rail_event_no_update AS ON UPDATE TO rail_event DO INSTEAD NOTHING;
CREATE RULE rail_event_no_delete AS ON DELETE TO rail_event DO INSTEAD NOTHING;
CREATE INDEX ON rail_event (advance_id);

-- A designated insurance nominee. Not the emergency contact: a nominee is
-- named by the worker, for the insurance purpose, with insurance consent.
CREATE TABLE nominee (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id      uuid NOT NULL REFERENCES worker(id),
  full_name      text NOT NULL,
  relationship   text NOT NULL,
  mobile         text CHECK (mobile IS NULL OR mobile ~ '^[6-9][0-9]{9}$'),
  consent_id     uuid NOT NULL REFERENCES consent_record(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  superseded_at  timestamptz
);
CREATE UNIQUE INDEX nominee_one_current ON nominee (worker_id) WHERE superseded_at IS NULL;

-- Eligible earnings: wages accrued in a period, up to and including the
-- business date, from attendance days that carry no anomaly flag, less
-- anything already settled for that period. A flagged day is not lost to the
-- worker (it goes to review), but no one lends on it. Future-dated attendance
-- never counts as earned.
CREATE OR REPLACE FUNCTION advance_eligible_paise(p_worker uuid, p_period text, p_as_of date)
RETURNS TABLE (employer_id uuid, earned_paise bigint, flagged_paise bigint,
               settled_paise bigint, eligible_paise bigint) AS $$
  WITH acc AS (
    SELECT le.employer_id, le.amount_paise,
           EXISTS (SELECT 1 FROM attendance_event a
                   WHERE a.id = le.source_id AND cardinality(a.anomaly_flags) > 0) AS flagged
    FROM ledger_entry le
    WHERE le.worker_id = p_worker AND le.wage_period = p_period
      AND le.account_type = 'WORKER_WAGE_PAYABLE' AND le.direction = 'CR'
      AND le.source_type = 'attendance'
      AND le.effective_date <= p_as_of
  ), settled AS (
    SELECT COALESCE(SUM(amount_paise), 0)::bigint AS s
    FROM ledger_entry
    WHERE worker_id = p_worker AND wage_period = p_period
      AND account_type = 'WORKER_WAGE_PAYABLE' AND direction = 'DR'
      AND effective_date <= p_as_of
  )
  SELECT (SELECT employer_id FROM acc GROUP BY employer_id ORDER BY count(*) DESC LIMIT 1),
         COALESCE(SUM(amount_paise), 0)::bigint,
         COALESCE(SUM(amount_paise) FILTER (WHERE flagged), 0)::bigint,
         (SELECT s FROM settled),
         GREATEST(COALESCE(SUM(amount_paise) FILTER (WHERE NOT flagged), 0)
                  - (SELECT s FROM settled), 0)::bigint
  FROM acc;
$$ LANGUAGE sql STABLE;
