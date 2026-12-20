-- 014 — Source and destination states as readers
--
-- The system was built for employers: every role is scoped through the
-- contracting chain. That leaves out the party holding the statutory levers.
--
-- Labour is on the Concurrent List. State governments notify the rules, fix
-- the minimum wage, license the contractor, inspect the site, and collect and
-- disburse the welfare cess. And a migrant worker has TWO states with a real
-- interest: the one with the site, and the one with the citizen.
--
-- worker.home_state and site.state are already recorded and indexed, so the
-- data is here. What is missing is a way to read by geography rather than by
-- employer. See docs/adr/0009-state-jurisdictions.md.
--
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


-- ── the two roles ───────────────────────────────────────────────────────────
--
-- Deliberately asymmetric, and the asymmetry is a privacy decision before it
-- is a technical one.
--
--   DESTINATION sees work on sites in its own state. Individual records by
--   default: it is that state's territory and its existing remit.
--
--   SOURCE sees its own citizens wherever they are. AGGREGATE by default;
--   individual records only against a recorded lawful basis. A source state
--   browsing the wage records of every citizen who left is surveillance of
--   people for being poor and mobile. A source state answering one family's
--   question is the protection those citizens are currently denied.

ALTER TABLE app_user DROP CONSTRAINT app_user_role_valid;
ALTER TABLE app_user ADD CONSTRAINT app_user_role_valid CHECK (role IN (
  'WORKER','SUPERVISOR','CONTRACTOR_ADMIN','EMPLOYER_ADMIN',
  'COMPLIANCE_MANAGER','FIELD_AGENT','PLATFORM_ADMIN','OMBUDSMAN',
  'STATE_LABOUR_DESTINATION','STATE_LABOUR_SOURCE'));

-- Which state this officer speaks for. Null for every other role.
ALTER TABLE app_user ADD COLUMN jurisdiction state_code;

ALTER TABLE app_user ADD CONSTRAINT app_user_jurisdiction_pairing CHECK (
  (role IN ('STATE_LABOUR_DESTINATION','STATE_LABOUR_SOURCE'))
  = (jurisdiction IS NOT NULL)
);

COMMENT ON COLUMN app_user.jurisdiction IS
  'The state this officer reads for. A destination jurisdiction reads sites '
  'in that state; a source jurisdiction reads workers whose home_state is it.';

CREATE INDEX app_user_by_jurisdiction ON app_user (jurisdiction, role)
  WHERE jurisdiction IS NOT NULL;

-- ── consent to be visible to one's own home state ───────────────────────────
--
-- A distinct purpose, not bundled with EMPLOYMENT. A worker may decline it
-- without losing anything else; a declining worker is absent from individual
-- lookups and still counted in aggregates, because an aggregate identifies
-- nobody.
ALTER TYPE consent_purpose ADD VALUE IF NOT EXISTS 'HOME_STATE';

-- ── every individual lookup, on the record ──────────────────────────────────
--
-- This table exists to be audited. A source state may ask about one of its
-- citizens; the asking is permanently recorded, with who asked and why.

CREATE TYPE jurisdiction_lookup_basis AS ENUM (
  'ACCIDENT_OR_DEATH_CLAIM',  -- a family claiming against an incident
  'FAMILY_REPORTED_MISSING',  -- no contact; the commonest real case
  'GRIEVANCE_RAISED',         -- the worker himself complained
  'WORKER_REQUEST',           -- the worker asked his home state for help
  'WELFARE_SCHEME_CHECK',     -- verifying eligibility for a state scheme
  'COURT_OR_STATUTORY_ORDER'
);

CREATE TABLE jurisdiction_lookup (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at            timestamptz NOT NULL DEFAULT now(),

  officer_id    uuid NOT NULL REFERENCES app_user(id),
  jurisdiction  state_code NOT NULL,
  worker_id     uuid NOT NULL REFERENCES worker(id) ON DELETE RESTRICT,

  basis         jurisdiction_lookup_basis NOT NULL,
  -- Free text is required: a basis code alone tells a later auditor nothing
  -- about whether the lookup was warranted.
  reason        text NOT NULL,
  reference     text,                       -- claim, FIR or file number

  CONSTRAINT jurisdiction_lookup_reason_meaningful
    CHECK (length(btrim(reason)) >= 10)
);

CREATE INDEX jurisdiction_lookup_by_officer ON jurisdiction_lookup (officer_id, at DESC);
CREATE INDEX jurisdiction_lookup_by_worker  ON jurisdiction_lookup (worker_id, at DESC);

-- Append-only, on the same device as the ledger. An audit trail somebody can
-- edit is not an audit trail, and this one exists precisely to be used against
-- the officers it records.
CREATE RULE jurisdiction_lookup_no_update AS
  ON UPDATE TO jurisdiction_lookup DO INSTEAD NOTHING;
CREATE RULE jurisdiction_lookup_no_delete AS
  ON DELETE TO jurisdiction_lookup DO INSTEAD NOTHING;

COMMENT ON TABLE jurisdiction_lookup IS
  'Every individual record a source state has asked to see, with who asked '
  'and why. Append-only.';
