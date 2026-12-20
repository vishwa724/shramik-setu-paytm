-- 007 — Audit log and database roles
--
-- Every access to personal data is logged with an asserted PURPOSE. Under
-- the DPDP Act, purpose limitation is an obligation; recording the purpose
-- on every access is how it becomes auditable rather than aspirational.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TABLE audit_log (
  id           bigserial PRIMARY KEY,
  actor_id     uuid REFERENCES app_user(id),
  actor_role   text,
  action       text NOT NULL,          -- READ | WRITE | EXPORT | LOGIN | CONSENT_CHANGE
  subject_type text NOT NULL,          -- worker | ledger | attendance | ...
  subject_id   text,
  worker_id    uuid REFERENCES worker(id),
  purpose      consent_purpose,        -- required for personal-data access
  ip_address   inet,
  user_agent   text,
  detail       jsonb,
  occurred_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ON audit_log (worker_id, occurred_at DESC);
CREATE INDEX ON audit_log (actor_id, occurred_at DESC);
CREATE INDEX ON audit_log (subject_type, subject_id);
CREATE INDEX ON audit_log (occurred_at);

-- Audit records are evidence.
CREATE RULE audit_no_update AS ON UPDATE TO audit_log DO INSTEAD NOTHING;
CREATE RULE audit_no_delete AS ON DELETE TO audit_log DO INSTEAD NOTHING;

COMMENT ON COLUMN audit_log.purpose IS
  'Purpose asserted at access time. Access to personal data without a '
  'declared purpose is a DPDP violation, and here it is a detectable one.';

-- Consent gate: is there a live consent for this worker and purpose?
CREATE OR REPLACE FUNCTION has_active_consent(
  p_worker_id uuid, p_purpose consent_purpose
) RETURNS boolean AS $$
  SELECT EXISTS (
    SELECT 1 FROM consent_record
    WHERE worker_id = p_worker_id
      AND purpose   = p_purpose
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  );
$$ LANGUAGE sql STABLE;

-- ────────────────────── application role ──────────────────────
-- Rules already make UPDATE/DELETE on the ledger no-ops. Revoking the grants
-- as well means an attempt errors loudly instead of silently doing nothing —
-- a much better failure mode to discover in development.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shramik_app') THEN
    CREATE ROLE shramik_app NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO shramik_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO shramik_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO shramik_app;

-- Immutable tables: insert and read only.
REVOKE UPDATE, DELETE ON ledger_entry    FROM shramik_app;
REVOKE UPDATE, DELETE ON audit_log       FROM shramik_app;
REVOKE DELETE           ON consent_record FROM shramik_app;
REVOKE DELETE           ON worker         FROM shramik_app;
REVOKE DELETE           ON attendance_event FROM shramik_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT ON TABLES TO shramik_app;
