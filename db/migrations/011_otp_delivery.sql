-- 011 — OTP delivery tracking
--
-- "I never got the code" is the most common support call in any OTP system,
-- and on a construction site at 7am it is the difference between a gang being
-- marked present and a supervisor giving up on the app. Every attempt is
-- recorded with its channel, provider, outcome and latency so the question is
-- answerable without guessing.
--
-- VOICE IS NOT A FALLBACK FOR ACCESSIBILITY. A large share of this workforce
-- cannot read an SMS in any script. For many workers voice is the ONLY channel
-- that works, which is why channel is chosen from the worker's own profile
-- rather than only reached after SMS fails.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TYPE delivery_channel AS ENUM ('SMS', 'VOICE', 'WHATSAPP', 'CONSOLE');

CREATE TYPE delivery_status AS ENUM (
  'PENDING',      -- handed to the provider, outcome unknown
  'SENT',         -- provider accepted it
  'DELIVERED',    -- provider confirmed handset delivery
  'FAILED',       -- provider rejected it, or the call did not connect
  'UNDELIVERED'   -- accepted then failed downstream
);

CREATE TABLE otp_delivery (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id        uuid NOT NULL REFERENCES otp_challenge(id) ON DELETE CASCADE,

  channel             delivery_channel NOT NULL,
  provider            text NOT NULL,
  language            language_code NOT NULL,

  -- Which attempt this was for the challenge. 1 = first choice channel,
  -- 2 = fallback, and so on.
  attempt             smallint NOT NULL DEFAULT 1,

  status              delivery_status NOT NULL DEFAULT 'PENDING',
  provider_message_id text,
  error_code          text,
  error_detail        text,

  -- DLT template actually used. TRAI requires transactional SMS in India to
  -- match a pre-registered template; recording it makes a rejection
  -- diagnosable rather than mysterious.
  template_id         text,

  requested_at        timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  latency_ms          integer,

  CONSTRAINT delivery_attempt_sane CHECK (attempt BETWEEN 1 AND 5),
  CONSTRAINT delivery_latency_sane CHECK (latency_ms IS NULL OR latency_ms >= 0)
);

CREATE INDEX ON otp_delivery (challenge_id, attempt);
CREATE INDEX ON otp_delivery (status, requested_at DESC);
CREATE INDEX ON otp_delivery (channel, provider, requested_at DESC);

COMMENT ON TABLE otp_delivery IS
  'One row per delivery attempt. The message body is NEVER stored — it '
  'contains the code.';

-- Operational view: are codes actually reaching people, by channel?
-- Watched during a pilot; a collapse in SMS delivery on one carrier is
-- otherwise invisible until workers start complaining.
CREATE OR REPLACE VIEW otp_delivery_health AS
SELECT
  date_trunc('hour', requested_at)                     AS hour,
  channel,
  provider,
  count(*)                                             AS attempts,
  count(*) FILTER (WHERE status IN ('SENT','DELIVERED')) AS succeeded,
  count(*) FILTER (WHERE status IN ('FAILED','UNDELIVERED')) AS failed,
  round(
    100.0 * count(*) FILTER (WHERE status IN ('SENT','DELIVERED'))
    / NULLIF(count(*), 0), 1)                          AS success_pct,
  round(avg(latency_ms))                               AS avg_latency_ms,
  max(latency_ms)                                      AS max_latency_ms
FROM otp_delivery
GROUP BY 1, 2, 3
ORDER BY 1 DESC, 2;

COMMENT ON VIEW otp_delivery_health IS
  'Per-hour delivery success by channel. A silent SMS failure looks like '
  'workers refusing to use the app.';
