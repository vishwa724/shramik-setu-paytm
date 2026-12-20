-- 005 — Attendance
--
-- Volume: ~5 lakh events/day at Year 7. Partitioned monthly by work_date;
-- cold partitions detach to object storage after 24 months.
--
-- Two principles enforced here:
--   1. work_date is a DATE, not a timestamp. A shift belongs to a calendar
--      day, not an instant. Offline capture makes this distinction real:
--      captured_at and synced_at can differ by days.
--   2. Anomalies FLAG, they never block. A worker must never lose a day's
--      wage because GPS drifted or a selfie failed. Flags route to a human.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TABLE attendance_event (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  deployment_id   uuid NOT NULL REFERENCES deployment(id) ON DELETE RESTRICT,
  worker_id       uuid NOT NULL REFERENCES worker(id) ON DELETE RESTRICT,
  site_id         uuid NOT NULL REFERENCES site(id),
  work_date       date NOT NULL,

  status          attendance_status NOT NULL,
  hours_worked    numeric(4,2) NOT NULL DEFAULT 0,
  overtime_hours  numeric(4,2) NOT NULL DEFAULT 0,
  absence_reason  text,

  marked_by       uuid NOT NULL REFERENCES app_user(id),
  source          attendance_source NOT NULL DEFAULT 'SUPERVISOR_APP',
  device_id       text NOT NULL,
  captured_at     timestamptz NOT NULL,   -- on-device clock, offline capture
  synced_at       timestamptz NOT NULL DEFAULT now(),

  geo_lon         double precision,
  geo_lat         double precision,
  geo_accuracy_m  numeric(6,2),

  liveness_ref    text,                   -- object-store key, sampled only
  liveness_score  numeric(4,3),

  anomaly_flags   anomaly_flag[] NOT NULL DEFAULT '{}',

  -- Worker's own end-of-day confirmation. Both the anti-fraud mechanism and
  -- the trust-building mechanism, in one field.
  worker_confirmed     boolean,
  worker_confirmed_at  timestamptz,

  PRIMARY KEY (id, work_date),
  -- One attendance record per deployment per day. Idempotency for the
  -- offline sync path depends on this.
  UNIQUE (deployment_id, work_date),

  CONSTRAINT att_hours_sane    CHECK (hours_worked BETWEEN 0 AND 24),
  CONSTRAINT att_overtime_sane CHECK (overtime_hours BETWEEN 0 AND 12),
  CONSTRAINT att_present_has_hours
    CHECK (status <> 'PRESENT' OR hours_worked > 0),
  CONSTRAINT att_absent_has_no_hours
    CHECK (status <> 'ABSENT' OR (hours_worked = 0 AND overtime_hours = 0)),
  CONSTRAINT att_geo_pair
    CHECK ((geo_lon IS NULL) = (geo_lat IS NULL)),
  CONSTRAINT att_lon_range CHECK (geo_lon IS NULL OR geo_lon BETWEEN -180 AND 180),
  CONSTRAINT att_lat_range CHECK (geo_lat IS NULL OR geo_lat BETWEEN  -90 AND  90)
) PARTITION BY RANGE (work_date);

CREATE INDEX ON attendance_event (site_id, work_date);
CREATE INDEX ON attendance_event (worker_id, work_date DESC);
CREATE INDEX ON attendance_event (work_date) WHERE anomaly_flags <> '{}';
CREATE INDEX ON attendance_event (deployment_id, work_date DESC);

COMMENT ON COLUMN attendance_event.captured_at IS
  'On-device capture time. May precede synced_at by days — sites lose network.';
COMMENT ON COLUMN attendance_event.anomaly_flags IS
  'Advisory only. Never blocks accrual; routes to human review.';

-- Partition management -------------------------------------------------

CREATE OR REPLACE FUNCTION ensure_attendance_partition(p_month date)
RETURNS text AS $$
DECLARE
  v_start date := date_trunc('month', p_month)::date;
  v_end   date := (date_trunc('month', p_month) + INTERVAL '1 month')::date;
  v_name  text := 'attendance_event_' || to_char(v_start, 'YYYY_MM');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = v_name) THEN
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF attendance_event FOR VALUES FROM (%L) TO (%L)',
      v_name, v_start, v_end);
  END IF;
  RETURN v_name;
END $$ LANGUAGE plpgsql;

-- Rolling window: previous month through twelve months ahead.
DO $$
DECLARE m date;
BEGIN
  FOR m IN
    SELECT generate_series(
      date_trunc('month', CURRENT_DATE - INTERVAL '1 month'),
      date_trunc('month', CURRENT_DATE + INTERVAL '12 months'),
      INTERVAL '1 month')::date
  LOOP
    PERFORM ensure_attendance_partition(m);
  END LOOP;
END $$;

-- Geo-fence evaluation --------------------------------------------------

-- Metres-to-degrees is latitude dependent; at Indian latitudes one degree of
-- longitude is roughly 100 km. Approximation is acceptable because the
-- buffer exists to absorb GPS error, which is far larger than this error.
CREATE OR REPLACE FUNCTION is_within_geofence(
  p_site_id uuid, p_lon double precision, p_lat double precision
) RETURNS boolean AS $$
DECLARE
  v_fence  polygon;
  v_buf_m  integer;
  v_deg    double precision;
BEGIN
  IF p_lon IS NULL OR p_lat IS NULL THEN
    RETURN NULL;  -- unknown, not "outside"
  END IF;
  SELECT geofence, geofence_buffer_m INTO v_fence, v_buf_m
  FROM site WHERE id = p_site_id;
  IF v_fence IS NULL THEN RETURN NULL; END IF;

  IF point(p_lon, p_lat) <@ v_fence THEN RETURN true; END IF;

  v_deg := v_buf_m / 111000.0;
  RETURN (point(p_lon, p_lat) <-> v_fence) <= v_deg;
END $$ LANGUAGE plpgsql STABLE;

-- Flag anomalies on write. Advisory only — never raises.
CREATE OR REPLACE FUNCTION flag_attendance_anomalies() RETURNS trigger AS $$
DECLARE
  v_flags anomaly_flag[] := '{}';
  v_inside boolean;
BEGIN
  v_inside := is_within_geofence(NEW.site_id, NEW.geo_lon, NEW.geo_lat);
  IF v_inside IS FALSE THEN
    v_flags := v_flags || 'OUTSIDE_GEOFENCE'::anomaly_flag;
  END IF;

  IF NEW.geo_accuracy_m IS NOT NULL AND NEW.geo_accuracy_m > 100 THEN
    v_flags := v_flags || 'LOW_GPS_ACCURACY'::anomaly_flag;
  END IF;

  -- Retroactive marking beyond 36h of the shift.
  IF NEW.synced_at - NEW.captured_at > INTERVAL '36 hours' THEN
    v_flags := v_flags || 'BACKDATED'::anomaly_flag;
  END IF;

  IF NEW.liveness_score IS NOT NULL AND NEW.liveness_score < 0.5 THEN
    v_flags := v_flags || 'LIVENESS_FAILED'::anomaly_flag;
  END IF;

  -- Same worker marked present at a different site the same day.
  IF NEW.status IN ('PRESENT','HALF_DAY') AND EXISTS (
      SELECT 1 FROM attendance_event a
      WHERE a.worker_id = NEW.worker_id
        AND a.work_date = NEW.work_date
        AND a.site_id  <> NEW.site_id
        AND a.status IN ('PRESENT','HALF_DAY')
        AND a.id <> NEW.id)
  THEN
    v_flags := v_flags || 'DUPLICATE_ACROSS_SITES'::anomaly_flag;
  END IF;

  NEW.anomaly_flags := (
    SELECT COALESCE(array_agg(DISTINCT f), '{}')
    FROM unnest(NEW.anomaly_flags || v_flags) AS f
  );
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER attendance_flag_anomalies
  BEFORE INSERT OR UPDATE ON attendance_event
  FOR EACH ROW EXECUTE FUNCTION flag_attendance_anomalies();
