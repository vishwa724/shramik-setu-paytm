-- 009 — Authentication
--
-- OTP only. No passwords, deliberately: a shared site phone and a supervisor
-- who writes credentials on a wall are the realistic conditions here, and a
-- password would be shared within a week.
--
-- Threat model this schema addresses:
--   * OTP interception       → short expiry, single use, attempt cap
--   * OTP brute force        → 6 digits with 5 attempts is 1-in-200,000
--   * database compromise    → codes are HMAC-hashed, never stored in clear
--   * SMS-bombing a worker   → per-mobile and per-IP request rate limits
--   * refresh token theft    → rotation with family-wide reuse detection
--   * user enumeration       → identical response whether or not a user exists
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


-- A worker who checks their own balance authenticates as an app_user whose
-- role is WORKER, linked back to their worker record.
ALTER TABLE app_user
  ADD COLUMN worker_id uuid REFERENCES worker(id),
  ADD COLUMN last_login_at timestamptz,
  ADD COLUMN locked_until timestamptz;

CREATE UNIQUE INDEX app_user_worker_key ON app_user (worker_id)
  WHERE worker_id IS NOT NULL;

COMMENT ON COLUMN app_user.locked_until IS
  'Set after repeated OTP failures. Protects the account without a support call.';

CREATE TYPE otp_purpose AS ENUM ('LOGIN', 'DEVICE_BINDING', 'STEP_UP');

CREATE TABLE otp_challenge (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile        text NOT NULL,
  purpose       otp_purpose NOT NULL DEFAULT 'LOGIN',

  -- HMAC-SHA256 of the code under a server-held secret. A database dump alone
  -- does not yield usable codes.
  code_hash     bytea NOT NULL,

  attempts      smallint NOT NULL DEFAULT 0,
  max_attempts  smallint NOT NULL DEFAULT 5,

  -- Recorded for rate limiting and abuse investigation.
  request_ip    inet,
  user_agent    text,
  device_id     text,

  expires_at    timestamptz NOT NULL,
  consumed_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT otp_mobile_format CHECK (mobile ~ '^[6-9][0-9]{9}$'),
  CONSTRAINT otp_attempts_sane CHECK (attempts >= 0 AND attempts <= max_attempts)
);

CREATE INDEX ON otp_challenge (mobile, created_at DESC);
CREATE INDEX ON otp_challenge (expires_at);
CREATE INDEX ON otp_challenge (request_ip, created_at DESC);

-- At most one live challenge per mobile and purpose. A second request
-- supersedes the first rather than leaving two valid codes in play.
CREATE UNIQUE INDEX otp_one_live_per_mobile
  ON otp_challenge (mobile, purpose)
  WHERE consumed_at IS NULL;

COMMENT ON TABLE otp_challenge IS
  'One-time codes, hashed at rest. Never log or return the plaintext code '
  'outside the delivery channel.';

-- ───────────────────────── refresh tokens ─────────────────────────
--
-- Rotation with family-based reuse detection: each refresh issues a new token
-- and revokes the old one. If a REVOKED token is presented, the token has been
-- stolen and replayed — so the entire family is revoked and the session dies.

CREATE TABLE refresh_token (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,

  -- All descendants of one login share a family id.
  family_id    uuid NOT NULL,

  token_hash   bytea NOT NULL UNIQUE,
  device_id    text,
  issued_ip    inet,

  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  revoked_reason text,
  replaced_by  uuid REFERENCES refresh_token(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ON refresh_token (user_id, created_at DESC);
CREATE INDEX ON refresh_token (family_id);
CREATE INDEX ON refresh_token (expires_at);

COMMENT ON COLUMN refresh_token.family_id IS
  'Presenting an already-revoked token means replay. Revoke the whole family.';

-- Revoke every token in a family. Called on detected reuse and on logout.
CREATE OR REPLACE FUNCTION revoke_token_family(p_family uuid, p_reason text)
RETURNS integer AS $$
DECLARE v_n integer;
BEGIN
  UPDATE refresh_token
     SET revoked_at = now(), revoked_reason = p_reason
   WHERE family_id = p_family AND revoked_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$ LANGUAGE plpgsql;

-- Retention. OTP challenges and dead tokens are not evidence; purge them.
CREATE OR REPLACE FUNCTION purge_expired_auth()
RETURNS TABLE (otps_deleted integer, tokens_deleted integer) AS $$
DECLARE v_o integer; v_t integer;
BEGIN
  DELETE FROM otp_challenge WHERE expires_at < now() - INTERVAL '1 day';
  GET DIAGNOSTICS v_o = ROW_COUNT;
  DELETE FROM refresh_token WHERE expires_at < now() - INTERVAL '30 days';
  GET DIAGNOSTICS v_t = ROW_COUNT;
  otps_deleted := v_o; tokens_deleted := v_t;
  RETURN NEXT;
END $$ LANGUAGE plpgsql;

-- ───────────────────────── organisation scoping ─────────────────────────
--
-- Row-level visibility follows the contractor chain. A principal employer sees
-- every organisation beneath it; a contractor sees only itself and its own
-- sub-contractors. Recursive so arbitrary chain depth works.

CREATE OR REPLACE FUNCTION organisation_subtree(p_root uuid)
RETURNS TABLE (id uuid) AS $$
  WITH RECURSIVE tree AS (
    SELECT o.id FROM organisation o WHERE o.id = p_root
    UNION ALL
    SELECT c.id FROM organisation c JOIN tree t ON c.parent_id = t.id
  )
  SELECT tree.id FROM tree;
$$ LANGUAGE sql STABLE;

COMMENT ON FUNCTION organisation_subtree(uuid) IS
  'Visibility scope. An employer sees their whole chain; a contractor sees '
  'only their own branch. Nobody sees sideways across employers.';
