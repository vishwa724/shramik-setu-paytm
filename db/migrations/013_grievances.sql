-- 013 — Grievances
--
-- A worker saying that something is wrong, and the record of what was done
-- about it.
--
-- The design question that matters is not storage, it is WHO CAN SEE IT. A
-- worker's grievance is usually about the contractor who employs him: unpaid
-- days, a deduction nobody explained, a supervisor demanding a cut. If that
-- contractor is the only party who sees the complaint, the mechanism is worse
-- than useless — it is a list of people to punish.
--
-- So a grievance is visible to the principal employer above the contractor and
-- to the ombudsman from the moment it is raised. The contractor sees it only
-- once someone has deliberately directed it to them. That is enforced in
-- ScopeService, and the column that carries it is `disclosed_to_contractor`.
--
-- The grievance row itself is mutable — a status moves, a resolution gets
-- written. Its HISTORY is not: every change appends a grievance_event, and
-- those rows cannot be updated or deleted. What was said, and when, and by
-- whom, survives whatever the current status happens to be.
--
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TYPE grievance_category AS ENUM (
  'WAGE_NOT_PAID',       -- the day was worked and the money did not arrive
  'WAGE_UNDERPAID',      -- paid, but less than agreed or less than the floor
  'UNEXPLAINED_DEDUCTION',
  'ATTENDANCE_WRONG',    -- the register disagrees with the worker
  'UNSAFE_CONDITIONS',
  'HARASSMENT',
  'DOCUMENT_WITHHELD',   -- identity or bank papers held by an employer
  'OTHER'
);

CREATE TYPE grievance_status AS ENUM (
  'OPEN',          -- raised, nobody has picked it up
  'ACKNOWLEDGED',  -- a human has seen it and said so
  'IN_PROGRESS',
  'RESOLVED',
  'REJECTED',      -- looked at, found to be unfounded — with a reason
  'WITHDRAWN'      -- the worker withdrew it
);

CREATE TABLE grievance (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference     text NOT NULL UNIQUE,   -- what the worker is told on the phone

  worker_id     uuid NOT NULL REFERENCES worker(id) ON DELETE RESTRICT,
  -- Optional because a worker may be complaining precisely BECAUSE no
  -- deployment was ever recorded for him.
  deployment_id uuid REFERENCES deployment(id) ON DELETE RESTRICT,
  site_id       uuid REFERENCES site(id),
  contractor_id uuid REFERENCES organisation(id),
  employer_id   uuid REFERENCES organisation(id),

  category      grievance_category NOT NULL,
  status        grievance_status NOT NULL DEFAULT 'OPEN',

  -- What the worker said. `description` may be a transcript; `audio_ref` is the
  -- recording it came from. A worker who cannot write must not be reduced to a
  -- category code, and a transcript is evidence only if the audio survives it.
  description   text,
  audio_ref     text,
  language      text NOT NULL DEFAULT 'hi-IN',

  -- Who put it into the system. A field agent or a call centre operator may
  -- raise one on the worker's behalf; the worker is still the complainant.
  raised_by     uuid REFERENCES app_user(id),
  raised_channel text NOT NULL DEFAULT 'WORKER_APP',

  -- The disclosure gate described above. False until someone decides the
  -- contractor should answer for it.
  disclosed_to_contractor boolean NOT NULL DEFAULT false,
  disclosed_at  timestamptz,

  assigned_to   uuid REFERENCES app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz,

  -- A resolution has to say something. "Resolved" with no words is how a
  -- backlog gets cleared without anything being fixed.
  CONSTRAINT grievance_needs_words
    CHECK (description IS NOT NULL OR audio_ref IS NOT NULL),
  CONSTRAINT grievance_disclosure_pair
    CHECK ((disclosed_to_contractor = false) = (disclosed_at IS NULL))
);

COMMENT ON COLUMN grievance.disclosed_to_contractor IS
  'A grievance is usually ABOUT the contractor. It reaches the employer and '
  'the ombudsman immediately; the contractor sees it only when directed to.';

CREATE INDEX grievance_open_queue
  ON grievance (employer_id, created_at DESC)
  WHERE status IN ('OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS');
CREATE INDEX grievance_by_worker ON grievance (worker_id, created_at DESC);
CREATE INDEX grievance_by_contractor ON grievance (contractor_id, created_at DESC);

-- ───────────────────────────── the history ─────────────────────────────

CREATE TABLE grievance_event (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id uuid NOT NULL REFERENCES grievance(id) ON DELETE RESTRICT,
  at           timestamptz NOT NULL DEFAULT now(),
  actor_id     uuid REFERENCES app_user(id),

  -- Null on the row that opens the grievance.
  from_status  grievance_status,
  to_status    grievance_status NOT NULL,
  note         text,
  audio_ref    text
);

CREATE INDEX grievance_event_by_grievance ON grievance_event (grievance_id, at);

-- Append-only, enforced here rather than trusted to application code. The same
-- device as the ledger: the rule survives a future developer, a migration and
-- a direct psql session.
CREATE RULE grievance_event_no_update AS
  ON UPDATE TO grievance_event DO INSTEAD NOTHING;
CREATE RULE grievance_event_no_delete AS
  ON DELETE TO grievance_event DO INSTEAD NOTHING;

COMMENT ON TABLE grievance_event IS
  'Append-only history. The grievance row shows where a complaint stands; '
  'this table shows how it got there, and cannot be rewritten.';

-- ─────────────────────── the reference a worker hears ───────────────────────

-- Short, spoken over a bad line, written on a hand. Digits only after the
-- prefix: letters are the first thing to go wrong when a code is read aloud
-- across a language boundary.
CREATE SEQUENCE grievance_reference_seq;

CREATE OR REPLACE FUNCTION next_grievance_reference() RETURNS text
LANGUAGE sql AS $$
  SELECT 'SS-' || to_char(now(), 'YY') || '-' ||
         lpad(nextval('grievance_reference_seq')::text, 6, '0');
$$;

-- ─────────────────────────── status bookkeeping ───────────────────────────

CREATE OR REPLACE FUNCTION touch_grievance() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  IF NEW.status IN ('RESOLVED', 'REJECTED', 'WITHDRAWN')
     AND OLD.status NOT IN ('RESOLVED', 'REJECTED', 'WITHDRAWN') THEN
    NEW.resolved_at := now();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER grievance_touch
  BEFORE UPDATE ON grievance
  FOR EACH ROW EXECUTE FUNCTION touch_grievance();
