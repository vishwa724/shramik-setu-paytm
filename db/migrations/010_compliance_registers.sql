-- 010 — Statutory registers and inspection access
--
-- The wedge product. A principal employer's exposure under the OSH Code and
-- the Code on Wages is evidenced by registers that are supposed to be kept
-- contemporaneously and almost never are — they get reconstructed the weekend
-- before an inspection.
--
-- Here they are generated from the ledger, which means they cannot disagree
-- with what the worker was actually paid.
--
-- Two properties matter for a document that may end up in front of an
-- inspector or a court:
--   1. Every register cites the statute and state rule it answers to.
--   2. Every register carries a content hash, so a copy produced later can be
--      proved identical to the one generated on the day.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TYPE register_type AS ENUM (
  'MUSTER_ROLL',
  'WAGE_REGISTER',
  'DEDUCTION_REGISTER',
  'OVERTIME_REGISTER',
  'REGISTER_OF_WORKERS',
  'ADVANCES_REGISTER'
);

CREATE TABLE compliance_register (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id         uuid NOT NULL REFERENCES site(id),
  employer_id     uuid NOT NULL REFERENCES organisation(id),
  type            register_type NOT NULL,
  -- 'YYYY-MM'
  period          text NOT NULL,
  state           state_code NOT NULL,

  -- Which law and which state rule this document answers to. An inspector
  -- will ask; being able to answer instantly is worth more than the document.
  statutory_basis text[] NOT NULL,

  row_count       integer NOT NULL,
  -- SHA-256 over the canonical JSON payload. Tamper evidence for a document
  -- that may be produced again months later.
  content_hash    bytea NOT NULL,
  payload         jsonb NOT NULL,

  generated_at    timestamptz NOT NULL DEFAULT now(),
  generated_by    uuid REFERENCES app_user(id),

  CONSTRAINT register_period_format CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  CONSTRAINT register_rows_sane CHECK (row_count >= 0)
);

CREATE INDEX ON compliance_register (site_id, type, period);
CREATE INDEX ON compliance_register (employer_id, generated_at DESC);

-- A generated register is a record of what was asserted on a date. Later
-- regeneration produces a NEW row; the earlier one is never overwritten.
CREATE RULE register_no_update AS ON UPDATE TO compliance_register DO INSTEAD NOTHING;
CREATE RULE register_no_delete AS ON DELETE TO compliance_register DO INSTEAD NOTHING;

COMMENT ON TABLE compliance_register IS
  'Immutable record of each register as generated. Regeneration appends; it '
  'never rewrites, so a dispute about what was shown on a date is answerable.';

-- ───────────────────────── inspection links ─────────────────────────
--
-- An inspector or a client auditor needs to read registers without an account.
-- A time-limited, revocable, single-site token — never a permanent public URL.

CREATE TABLE inspection_link (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id       uuid NOT NULL REFERENCES site(id),
  -- SHA-256 of the token. The token itself is shown once, at creation.
  token_hash    bytea NOT NULL UNIQUE,
  register_types register_type[] NOT NULL,
  label         text,

  created_by    uuid NOT NULL REFERENCES app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,

  -- Access is logged: who looked at a worker's wage data, and when.
  access_count  integer NOT NULL DEFAULT 0,
  last_accessed_at timestamptz,
  last_accessed_ip inet,

  CONSTRAINT inspection_expiry_bounded
    CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '7 days')
);

CREATE INDEX ON inspection_link (site_id, created_at DESC);
CREATE INDEX ON inspection_link (expires_at);

COMMENT ON CONSTRAINT inspection_expiry_bounded ON inspection_link IS
  'Hard ceiling of 7 days. A link that never expires becomes a permanent '
  'unauthenticated window onto workers wage data.';

-- ───────────────────────── geo-fence construction ─────────────────────────
--
-- Builds a polygon from parallel coordinate arrays. Takes numeric arrays as
-- bind parameters rather than assembling a literal in application code, so
-- there is no string to inject into.

CREATE OR REPLACE FUNCTION polygon_from_points(
  p_lons double precision[],
  p_lats double precision[]
) RETURNS polygon AS $$
DECLARE
  v_parts text[] := '{}';
  i integer;
BEGIN
  IF array_length(p_lons, 1) IS DISTINCT FROM array_length(p_lats, 1) THEN
    RAISE EXCEPTION 'GEOFENCE_INVALID: longitude and latitude arrays differ in length'
      USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(array_length(p_lons, 1), 0) < 3 THEN
    RAISE EXCEPTION 'GEOFENCE_INVALID: a polygon needs at least three points'
      USING ERRCODE = 'check_violation';
  END IF;

  FOR i IN 1 .. array_length(p_lons, 1) LOOP
    IF p_lons[i] < -180 OR p_lons[i] > 180 OR p_lats[i] < -90 OR p_lats[i] > 90 THEN
      RAISE EXCEPTION 'GEOFENCE_INVALID: point % is out of range', i
        USING ERRCODE = 'check_violation';
    END IF;
    -- Values are already typed as double precision by the parameter binding,
    -- so this cannot carry anything but a number.
    v_parts := v_parts || format('(%s,%s)', p_lons[i], p_lats[i]);
  END LOOP;

  RETURN ('(' || array_to_string(v_parts, ',') || ')')::polygon;
END $$ LANGUAGE plpgsql IMMUTABLE;

COMMENT ON FUNCTION polygon_from_points IS
  'Safe geo-fence construction from bound numeric arrays. No string assembly '
  'in application code.';
