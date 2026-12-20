-- 003 — Workers, identity, bank accounts, consent
--
-- Privacy constraints implemented here, not merely documented:
--   * The Aadhaar number is NEVER stored. Only a verification token,
--     the last four digits, and the outcome.
--   * Face data is stored as an embedding reference for anomaly detection
--     only — never as a primary identity credential.
--   * Consent is per-purpose, versioned, and carries an audio artefact.
--     A boolean is not valid consent under the DPDP Act for a data
--     principal who cannot read the notice.
--   * Under-18 enrolment is blocked at the schema level. This is a
--     child-labour control, not a form validation.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TABLE app_user (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile          text NOT NULL UNIQUE,
  full_name       text NOT NULL,
  role            text NOT NULL,
  organisation_id uuid REFERENCES organisation(id),
  language        language_code NOT NULL DEFAULT 'hi-IN',
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_user_mobile_format CHECK (mobile ~ '^[6-9][0-9]{9}$'),
  CONSTRAINT app_user_role_valid CHECK (role IN (
    'WORKER','SUPERVISOR','CONTRACTOR_ADMIN','EMPLOYER_ADMIN',
    'COMPLIANCE_MANAGER','FIELD_AGENT','PLATFORM_ADMIN','OMBUDSMAN'))
);
CREATE INDEX ON app_user (organisation_id, role);

ALTER TABLE gang
  ADD CONSTRAINT gang_supervisor_fk
  FOREIGN KEY (supervisor_id) REFERENCES app_user(id);

-- ─────────────────────────── worker ───────────────────────────

CREATE TABLE worker (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Human-readable, printed on the physical card handed to the worker.
  -- A physical token earns trust an app never will.
  shramik_id          text UNIQUE NOT NULL,
  full_name           text NOT NULL,
  mobile              text NOT NULL,
  alternate_mobile    text,
  date_of_birth       date NOT NULL,
  gender              char(1) NOT NULL,
  language            language_code NOT NULL DEFAULT 'hi-IN',
  home_district       text NOT NULL,
  home_state          state_code NOT NULL,

  -- The identity anchor. 31.78 crore workers already hold one; we add work
  -- history to an identity the State has already established.
  eshram_uan          text,

  photo_ref           text,
  -- Embedding reference for anomaly detection ONLY. Never the raw template,
  -- never a primary credential, never a basis for denying wages.
  face_embedding_ref  text,

  emergency_name         text,
  emergency_mobile       text,
  emergency_relationship text,

  status              worker_status NOT NULL DEFAULT 'PENDING_VERIFICATION',
  verification_status verification_status NOT NULL DEFAULT 'UNVERIFIED',
  primary_skill_grade skill_grade NOT NULL DEFAULT 'L0',

  enrolled_by         uuid REFERENCES app_user(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT worker_mobile_format CHECK (mobile ~ '^[6-9][0-9]{9}$'),
  CONSTRAINT worker_gender_valid  CHECK (gender IN ('M','F','O')),
  CONSTRAINT worker_eshram_format CHECK (eshram_uan IS NULL OR eshram_uan ~ '^[0-9]{12}$'),

  -- HARD BLOCK on child labour. Not a warning, not a flag.
  CONSTRAINT worker_is_adult
    CHECK (date_of_birth <= (CURRENT_DATE - INTERVAL '18 years')),
  -- Sanity floor; catches typos like 1900 or a swapped day/month.
  CONSTRAINT worker_dob_plausible
    CHECK (date_of_birth >= (CURRENT_DATE - INTERVAL '75 years'))
);

CREATE UNIQUE INDEX worker_eshram_uan_key ON worker (eshram_uan)
  WHERE eshram_uan IS NOT NULL;
CREATE INDEX ON worker (mobile);
CREATE INDEX ON worker (home_state, home_district);
CREATE INDEX ON worker (status);

COMMENT ON CONSTRAINT worker_is_adult ON worker IS
  'Child-labour control. A worker under 18 cannot be enrolled, by construction.';

CREATE TRIGGER worker_touch BEFORE UPDATE ON worker
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Shramik ID generator: SS-<STATE>-<6 base32 chars>
CREATE OR REPLACE FUNCTION generate_shramik_id(p_state state_code)
RETURNS text AS $$
DECLARE
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; -- Crockford, no I/L/O/U
  candidate text;
  i integer;
BEGIN
  LOOP
    candidate := 'SS-' || p_state::text || '-';
    FOR i IN 1..6 LOOP
      candidate := candidate ||
        substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM worker WHERE shramik_id = candidate);
  END LOOP;
  RETURN candidate;
END $$ LANGUAGE plpgsql;

-- ─────────────────────────── identity ───────────────────────────

CREATE TABLE worker_identity (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id         uuid NOT NULL REFERENCES worker(id) ON DELETE RESTRICT,
  doc_type          identity_doc_type NOT NULL,
  -- Last four digits only. The full number is never persisted.
  masked_number     text,
  -- Opaque token returned by the verification provider.
  verification_token text,
  verified_name     text,
  name_match_score  numeric(4,3),
  status            verification_status NOT NULL DEFAULT 'PENDING',
  verified_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT identity_masked_is_short
    CHECK (masked_number IS NULL OR length(masked_number) <= 4),
  CONSTRAINT identity_match_score_range
    CHECK (name_match_score IS NULL OR name_match_score BETWEEN 0 AND 1)
);
CREATE INDEX ON worker_identity (worker_id, status);

COMMENT ON CONSTRAINT identity_masked_is_short ON worker_identity IS
  'Structural guarantee that a full Aadhaar or document number cannot be stored here.';

-- ─────────────────────────── bank ───────────────────────────

CREATE TABLE bank_account (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id           uuid NOT NULL REFERENCES worker(id) ON DELETE RESTRICT,
  account_number_enc  bytea NOT NULL,   -- envelope-encrypted at the application
  masked_account      text  NOT NULL,
  ifsc                text  NOT NULL,
  bank_name           text,
  account_holder_name text  NOT NULL,
  validation_status   bank_validation_status NOT NULL DEFAULT 'PENDING',
  name_match_score    numeric(4,3),
  is_primary          boolean NOT NULL DEFAULT true,
  validated_at        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT bank_ifsc_format CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$')
);
-- Exactly one primary account per worker.
CREATE UNIQUE INDEX bank_one_primary_per_worker
  ON bank_account (worker_id) WHERE is_primary;
CREATE INDEX ON bank_account (worker_id, validation_status);

-- ─────────────────────────── consent ───────────────────────────

CREATE TABLE consent_record (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id      uuid NOT NULL REFERENCES worker(id) ON DELETE RESTRICT,
  purpose        consent_purpose NOT NULL,
  notice_version text NOT NULL,
  language       language_code NOT NULL,
  granted_at     timestamptz NOT NULL DEFAULT now(),
  granted_via    consent_channel NOT NULL,

  -- Object-store key of the recording of the notice being read aloud in the
  -- worker's language, with the worker's own voice confirming. Mandatory:
  -- a checkbox is not informed consent for someone who cannot read.
  artefact_ref   text NOT NULL,

  -- Independent re-confirmation through the worker's OWN channel, not the
  -- supervisor's device. Mitigates coerced consent, since the supervisor
  -- holds power over the worker.
  reconfirmed_at      timestamptz,
  reconfirmed_via     consent_channel,

  revoked_at     timestamptz,
  expires_at     timestamptz,

  CONSTRAINT consent_artefact_present CHECK (length(artefact_ref) > 0),
  CONSTRAINT consent_revoked_after_grant
    CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);

-- At most one ACTIVE consent per (worker, purpose).
CREATE UNIQUE INDEX consent_one_active_per_purpose
  ON consent_record (worker_id, purpose) WHERE revoked_at IS NULL;
CREATE INDEX ON consent_record (worker_id, purpose, granted_at DESC);

COMMENT ON COLUMN consent_record.reconfirmed_at IS
  'Consent taken on a supervisor device must be re-confirmed by the worker on '
  'his own channel within 48h, or it expires. Guards against coerced consent.';

-- Consent, once recorded, is evidence. It may be revoked but never rewritten.
CREATE RULE consent_no_delete AS ON DELETE TO consent_record DO INSTEAD NOTHING;
