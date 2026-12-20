-- 001 — Extensions and enumerated types
--
-- Shramik Setu OS · system of record for contract and migrant labour.
--
-- Design notes
--   * PostGIS is NOT required. Site geo-fences use PostgreSQL's native
--     `polygon` type with the `<@` containment operator. At site scale
--     (hundreds of metres) treating lat/lon as planar introduces error well
--     below GPS accuracy. Migrate to PostGIS if district-level spatial
--     analytics is ever needed — see docs/adr/0002-geofencing-without-postgis.md
--   * All money is integer paise (bigint). Never float, never numeric.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid(), digest()
CREATE EXTENSION IF NOT EXISTS btree_gist; -- exclusion constraints on ranges

-- ─────────────────────────── organisations ───────────────────────────

CREATE TYPE org_type AS ENUM (
  'PRINCIPAL_EMPLOYER',   -- carries statutory liability for the chain
  'CONTRACTOR',
  'SUB_CONTRACTOR',
  'PARTNER'               -- insurer, NBFC, assessment body
);

CREATE TYPE state_code AS ENUM (
  'DL','UP','BR','HR','MH','KA','TN','TS','GJ','RJ','WB','OR','JH','MP','PB','AP'
);

CREATE TYPE site_status AS ENUM ('ACTIVE','PAUSED','CLOSED');

CREATE TYPE wage_cycle AS ENUM ('MONTHLY','FORTNIGHTLY','WEEKLY');

-- ─────────────────────────── workers ───────────────────────────

CREATE TYPE worker_status AS ENUM (
  'PENDING_VERIFICATION','ACTIVE','DEPLOYED','INACTIVE','SUSPENDED'
);

CREATE TYPE verification_status AS ENUM (
  'UNVERIFIED','PENDING','VERIFIED','FAILED','EXPIRED'
);

-- Aadhaar appears ONLY as offline XML / QR or via DigiLocker.
-- Online Aadhaar authentication is not performed and the Aadhaar number is
-- never stored. See 04_REGULATORY_AND_COMPLIANCE.md section 5.
CREATE TYPE identity_doc_type AS ENUM (
  'AADHAAR_OFFLINE','DIGILOCKER','PAN','VOTER_ID','DRIVING_LICENCE','ESHRAM'
);

CREATE TYPE bank_validation_status AS ENUM (
  'PENDING','VERIFIED','NAME_MISMATCH','FAILED'
);

CREATE TYPE language_code AS ENUM (
  'hi-IN','en-IN','bho-IN','mai-IN','bn-IN','or-IN'
);

-- Consent is per-purpose. Granting EMPLOYMENT consent never implies
-- INSURANCE, CREDIT or SHARING consent. Bundled consent is invalid under
-- the DPDP Act; the schema makes bundling structurally impossible.
CREATE TYPE consent_purpose AS ENUM (
  'EMPLOYMENT','PAYMENT','INSURANCE','SKILLING','CREDIT','SHARING','MARKETING'
);

CREATE TYPE consent_channel AS ENUM (
  'SUPERVISOR_APP','IVR','WHATSAPP','PAPER','WORKER_APP','FIELD_AGENT'
);

CREATE TYPE skill_grade AS ENUM ('L0','L1','L2','L3');

-- ─────────────────────────── work ───────────────────────────

CREATE TYPE wage_basis AS ENUM ('DAILY','PIECE_RATE','MONTHLY');

CREATE TYPE deployment_status AS ENUM ('ACTIVE','ENDED','SUSPENDED');

CREATE TYPE attendance_status AS ENUM (
  'PRESENT','ABSENT','HALF_DAY','LEAVE','HOLIDAY'
);

CREATE TYPE attendance_source AS ENUM (
  'SUPERVISOR_APP','WEB','BULK_IMPORT','FIELD_AGENT','CORRECTION'
);

-- Anomalies are FLAGGED, never blocking. A system that refuses to record
-- attendance because GPS drifted is abandoned by day three, and a worker
-- must never lose a day's wage to a failed selfie.
CREATE TYPE anomaly_flag AS ENUM (
  'OUTSIDE_GEOFENCE','MASS_MARKING','BACKDATED','DUPLICATE_ACROSS_SITES',
  'LIVENESS_FAILED','FACE_MISMATCH','IMPOSSIBLE_TRAVEL','DEVICE_ANOMALY',
  'LOW_GPS_ACCURACY'
);

-- ─────────────────────────── ledger ───────────────────────────

CREATE TYPE ledger_account AS ENUM (
  'WORKER_WAGE_PAYABLE',        -- liability of employer to worker
  'WORKER_ADVANCE_RECEIVABLE',  -- advances against future wages
  'WORKER_DEDUCTION',           -- statutory and non-statutory
  'EMPLOYER_WAGE_EXPENSE',
  'PLATFORM_FEE_RECEIVABLE',
  'ESCROW_FUNDED'               -- MIRROR of a partner-held balance.
                                -- The platform never holds funds; this
                                -- account tracks, it does not custody.
);

CREATE TYPE ledger_direction AS ENUM ('DR','CR');

CREATE TYPE ledger_source AS ENUM (
  'attendance','adjustment','payout','advance','dispute','reversal'
);

CREATE TYPE adjustment_type AS ENUM (
  'ADVANCE','DEDUCTION','BONUS','CORRECTION','DISPUTE_SETTLEMENT'
);

-- Every deduction must carry a typed reason. Free-text-only deductions are
-- rejected — an unexplained deduction should be structurally impossible.
CREATE TYPE deduction_reason AS ENUM (
  'PF','ESI','PROFESSIONAL_TAX','INCOME_TAX',          -- statutory
  'ADVANCE_RECOVERY','ACCOMMODATION','MEALS','TOOLS',  -- permitted, capped
  'DAMAGE','FINE','ABSENCE'
);
