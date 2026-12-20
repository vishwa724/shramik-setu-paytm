-- 002 — Organisations, projects, sites
--
-- The contractor chain is self-referential: a principal employer has
-- contractors, who may themselves have sub-contractors. Statutory liability
-- flows UP this chain to the principal employer, which is why the principal
-- employer is the buyer and the contractor is merely a user.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TABLE organisation (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name        text        NOT NULL,
  display_name      text,
  org_type          org_type    NOT NULL,
  parent_id         uuid        REFERENCES organisation(id),
  cin               text,
  pan               text,
  gstin             text,
  state             state_code  NOT NULL,
  -- Contractor licence under the OSH Code (threshold: 50+ contract workers)
  licence_number    text,
  licence_expiry    date,
  contact_name      text,
  contact_mobile    text,
  contact_email     text,
  is_active         boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT org_pan_format   CHECK (pan   IS NULL OR pan   ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  CONSTRAINT org_gstin_format CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9][Z][A-Z0-9]$'),
  -- A principal employer sits at the top of a chain and has no parent.
  CONSTRAINT org_principal_has_no_parent
    CHECK (org_type <> 'PRINCIPAL_EMPLOYER' OR parent_id IS NULL)
);

CREATE INDEX ON organisation (parent_id);
CREATE INDEX ON organisation (org_type, state);
COMMENT ON COLUMN organisation.parent_id IS
  'Self-referential contractor chain. Liability flows upward to the principal employer.';

CREATE TABLE project (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employer_id   uuid NOT NULL REFERENCES organisation(id),
  name          text NOT NULL,
  code          text,
  start_date    date,
  end_date      date,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_dates CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX ON project (employer_id);

CREATE TABLE site (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employer_id     uuid       NOT NULL REFERENCES organisation(id),
  project_id      uuid       REFERENCES project(id),
  name            text       NOT NULL,
  address_line    text,
  district        text       NOT NULL,
  state           state_code NOT NULL,

  -- Sites are not circles. A polygon of (lon, lat) vertices.
  -- Containment test: point(lon, lat) <@ geofence
  geofence        polygon    NOT NULL,
  -- Tolerance applied outside the polygon, in metres, before an
  -- OUTSIDE_GEOFENCE flag is raised. GPS on low-end handsets is poor.
  geofence_buffer_m integer  NOT NULL DEFAULT 100,

  wage_cycle      wage_cycle NOT NULL DEFAULT 'MONTHLY',
  -- Day of month by which wages must be paid for the preceding period.
  -- The Code on Wages requires payment within a prescribed wage period.
  wage_due_day    smallint   NOT NULL DEFAULT 7,

  status          site_status NOT NULL DEFAULT 'ACTIVE',
  opened_on       date,
  closed_on       date,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT site_buffer_sane CHECK (geofence_buffer_m BETWEEN 0 AND 2000),
  CONSTRAINT site_due_day     CHECK (wage_due_day BETWEEN 1 AND 28)
);

CREATE INDEX ON site (employer_id, status);
CREATE INDEX ON site (state, district);
COMMENT ON COLUMN site.geofence IS
  'Native PostgreSQL polygon of (longitude, latitude) points. No PostGIS dependency.';

-- Gang: the unit a supervisor actually marks attendance for.
CREATE TABLE gang (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id       uuid NOT NULL REFERENCES site(id),
  contractor_id uuid NOT NULL REFERENCES organisation(id),
  name          text NOT NULL,
  trade         text,
  supervisor_id uuid,          -- FK added in 003 once app_user exists
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON gang (site_id, is_active);
CREATE INDEX ON gang (contractor_id);

-- ─────────── updated_at maintenance ───────────

CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER organisation_touch BEFORE UPDATE ON organisation
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER site_touch BEFORE UPDATE ON site
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
