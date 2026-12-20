-- Model anomaly scores for attendance marks.
--
-- The rule trigger (005) catches marks that break a hard rule: outside the
-- fence, failed liveness, backdated. A padded muster can pass every rule (a
-- spoofed location at the site centre, no liveness check, synced inside 36 h)
-- and still look nothing like a real gang's morning. The risk service's
-- isolation forest scores each mark against what normal looks like; a mark at
-- or above its threshold gets MODEL_ANOMALY, which sends it to the same human
-- review queue and takes its wages out of the advance base until reviewed.

ALTER TYPE anomaly_flag ADD VALUE IF NOT EXISTS 'MODEL_ANOMALY';

CREATE TABLE IF NOT EXISTS attendance_anomaly_score (
  attendance_event_id uuid PRIMARY KEY,
  work_date           date NOT NULL,
  score               numeric(4,3) NOT NULL CHECK (score BETWEEN 0 AND 1),
  flagged             boolean NOT NULL,
  features            jsonb NOT NULL,
  model_version       text NOT NULL,
  scored_at           timestamptz NOT NULL DEFAULT now(),
  -- attendance_event is partitioned by work_date, so its key is (id, work_date).
  FOREIGN KEY (attendance_event_id, work_date) REFERENCES attendance_event (id, work_date)
);

COMMENT ON TABLE attendance_anomaly_score IS
  'Latest model score per attendance mark. Re-scoring overwrites; the flag it adds to attendance_event stays until a human reviews the mark.';
