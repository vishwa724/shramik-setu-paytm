-- 012 — Attendance anomaly review
--
-- Anomaly flags are raised automatically (migration 005) and never block a
-- wage. But a flag nobody looks at is worse than no flag: it lets the platform
-- claim it detects ghost workers while quietly detecting nothing.
--
-- This is the compliance manager's actual daily work — a queue of "someone
-- marked attendance 4 km from site" that a human has to judge. Sometimes it is
-- fraud, and often it is a worker legitimately sent to another location.
--
-- Reviewing a flag NEVER changes the attendance record or the wage. It records
-- a judgement about it. The wage was earned or it was not, and that question is
-- settled by the ledger, not by this table.
-- Transaction boundaries are owned by scripts/migrate.sh, which wraps this
-- file and its schema_migrations row in ONE transaction.


CREATE TYPE review_outcome AS ENUM (
  'LEGITIMATE',      -- explained; the flag was a false positive
  'CORRECTED',       -- a real error, fixed by a ledger adjustment
  'SUSPECTED_FRAUD', -- escalated to the principal employer
  'UNRESOLVED'       -- looked at, still unclear
);

ALTER TABLE attendance_event
  ADD COLUMN reviewed_at   timestamptz,
  ADD COLUMN reviewed_by   uuid REFERENCES app_user(id),
  ADD COLUMN review_outcome review_outcome,
  ADD COLUMN review_note   text;

COMMENT ON COLUMN attendance_event.review_outcome IS
  'A judgement about a flag. Never alters the attendance record or the wage — '
  'that question belongs to the ledger.';

-- The review queue: flagged, unreviewed, newest first.
CREATE INDEX attendance_pending_review
  ON attendance_event (site_id, work_date DESC)
  WHERE anomaly_flags <> '{}' AND reviewed_at IS NULL;

-- ───────────────────── contractor compliance score ─────────────────────
--
-- The principal employer's vendor-management view, and stickier than the
-- register product itself: it turns "am I exposed?" into a ranked list of
-- which contractor is the problem.
--
-- Deliberately built from things that are hard to fake — attendance capture
-- rate, minimum-wage breaches, unreviewed anomalies — rather than from
-- anything a contractor self-reports.

CREATE OR REPLACE FUNCTION contractor_compliance_score(
  p_employer_ids uuid[],
  p_from date,
  p_to   date
) RETURNS TABLE (
  contractor_id          uuid,
  contractor_name        text,
  licence_number         text,
  licence_expiry         date,
  active_workers         integer,
  expected_marks         integer,
  actual_marks           integer,
  capture_rate           numeric,
  flagged_marks          integer,
  unreviewed_flags       integer,
  min_wage_breaches      integer,
  workers_without_induction integer,
  score                  numeric
) AS $$
  WITH scope AS (
    SELECT DISTINCT d.contractor_id, d.id AS deployment_id, d.worker_id,
           d.induction_completed_at, d.rate_paise, d.min_wage_at_start_paise
      FROM deployment d
      JOIN site s ON s.id = d.site_id
     WHERE (s.employer_id = ANY(p_employer_ids)
            OR d.contractor_id = ANY(p_employer_ids))
       AND d.start_date <= p_to
       AND (d.end_date IS NULL OR d.end_date >= p_from)
  ),
  marks AS (
    SELECT sc.contractor_id,
           count(*)                                              AS actual,
           count(*) FILTER (WHERE a.anomaly_flags <> '{}')        AS flagged,
           count(*) FILTER (WHERE a.anomaly_flags <> '{}'
                              AND a.reviewed_at IS NULL)          AS unreviewed
      FROM scope sc
      JOIN attendance_event a ON a.deployment_id = sc.deployment_id
     WHERE a.work_date BETWEEN p_from AND p_to
     GROUP BY sc.contractor_id
  ),
  totals AS (
    SELECT sc.contractor_id,
           count(DISTINCT sc.worker_id)                           AS workers,
           count(DISTINCT sc.deployment_id)                       AS deployments,
           count(*) FILTER (WHERE sc.induction_completed_at IS NULL) AS no_induction,
           count(*) FILTER (WHERE sc.min_wage_at_start_paise IS NOT NULL
                              AND sc.rate_paise < sc.min_wage_at_start_paise) AS breaches
      FROM scope sc
     GROUP BY sc.contractor_id
  )
  SELECT
    o.id,
    o.legal_name,
    o.licence_number,
    o.licence_expiry,
    t.workers::int,
    -- Working days in the window, six-day week.
    (t.deployments * GREATEST(
      (p_to - p_from + 1) - ((p_to - p_from + 1) / 7), 1))::int      AS expected_marks,
    COALESCE(m.actual, 0)::int,
    ROUND(
      100.0 * COALESCE(m.actual, 0)
      / NULLIF(t.deployments * GREATEST(
          (p_to - p_from + 1) - ((p_to - p_from + 1) / 7), 1), 0), 1) AS capture_rate,
    COALESCE(m.flagged, 0)::int,
    COALESCE(m.unreviewed, 0)::int,
    t.breaches::int,
    t.no_induction::int,
    -- 100 minus weighted penalties, floored at zero. Weights say what the
    -- business actually cares about: a wage below the floor is the worst
    -- thing here by an order of magnitude.
    GREATEST(0, ROUND(
      100
      - LEAST(40, (100 - COALESCE(
          100.0 * m.actual / NULLIF(t.deployments * GREATEST(
            (p_to - p_from + 1) - ((p_to - p_from + 1) / 7), 1), 0), 0)) * 0.4)
      - LEAST(30, t.breaches * 30)
      - LEAST(20, COALESCE(m.unreviewed, 0) * 2)
      - LEAST(10, t.no_induction * 2)
    , 1))
  FROM totals t
  JOIN organisation o ON o.id = t.contractor_id
  LEFT JOIN marks m ON m.contractor_id = t.contractor_id
  ORDER BY 12 ASC, o.legal_name;
$$ LANGUAGE sql STABLE;

COMMENT ON FUNCTION contractor_compliance_score IS
  'Vendor-management view for a principal employer. Built from evidence a '
  'contractor cannot self-report: capture rate, wage breaches, unreviewed '
  'anomalies, missing inductions.';
