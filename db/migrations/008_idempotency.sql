-- 008 — Idempotency
--
-- The supervisor app syncs attendance captured offline, over a poor network,
-- from a phone that may retry. Every mutating endpoint therefore accepts an
-- Idempotency-Key and replaying it returns the ORIGINAL result rather than
-- repeating the effect.
--
-- This is not a nicety. The worst failure mode in this business is paying a
-- worker twice, or not at all, because of a retry.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TABLE idempotency_key (
  key           text PRIMARY KEY,
  endpoint      text NOT NULL,
  -- Hash of the request body. A replay with the SAME key but a DIFFERENT body
  -- is a client bug and must be rejected loudly, not silently served the
  -- earlier response.
  request_hash  bytea NOT NULL,
  status        text NOT NULL DEFAULT 'IN_PROGRESS',
  response_code integer,
  response_body jsonb,
  actor_id      uuid REFERENCES app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  -- Retention: keys expire so the table does not grow without bound.
  expires_at    timestamptz NOT NULL DEFAULT (now() + INTERVAL '7 days'),

  CONSTRAINT idem_status_valid
    CHECK (status IN ('IN_PROGRESS','COMPLETED','FAILED'))
);

CREATE INDEX ON idempotency_key (expires_at);
CREATE INDEX ON idempotency_key (endpoint, created_at DESC);

COMMENT ON TABLE idempotency_key IS
  'Replay protection for mutating endpoints. A retry returns the original '
  'result; a same-key-different-body request is rejected as a client bug.';

CREATE OR REPLACE FUNCTION purge_expired_idempotency_keys()
RETURNS integer AS $$
DECLARE v_n integer;
BEGIN
  DELETE FROM idempotency_key WHERE expires_at < now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$ LANGUAGE plpgsql;
