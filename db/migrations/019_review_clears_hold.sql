-- A flagged day a reviewer has cleared counts again.
--
-- Until now any anomaly flag kept a day's wages out of the advance base for
-- good, even after a person reviewed the mark and found it legitimate. The
-- flags stay on the mark as history; what decides the hold is the review.
--
-- Also: a reversed posting and its reversal cancel out. Before, reversing an
-- accrual (a correction) was counted again as a wage settlement, so the
-- worker lost the amount twice.

CREATE OR REPLACE FUNCTION attendance_on_hold(p_flags anomaly_flag[], p_outcome review_outcome)
RETURNS boolean AS $$
  SELECT cardinality(p_flags) > 0 AND p_outcome IS DISTINCT FROM 'LEGITIMATE';
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION advance_eligible_paise(p_worker uuid, p_period text, p_as_of date)
RETURNS TABLE (employer_id uuid, earned_paise bigint, flagged_paise bigint,
               settled_paise bigint, eligible_paise bigint) AS $$
  WITH acc AS (
    SELECT le.employer_id, le.amount_paise,
           EXISTS (SELECT 1 FROM attendance_event a
                   WHERE a.id = le.source_id AND attendance_on_hold(a.anomaly_flags, a.review_outcome)) AS flagged
    FROM ledger_entry le
    WHERE le.worker_id = p_worker AND le.wage_period = p_period
      AND le.account_type = 'WORKER_WAGE_PAYABLE' AND le.direction = 'CR'
      AND le.source_type = 'attendance'
      AND le.effective_date <= p_as_of
      AND NOT EXISTS (SELECT 1 FROM ledger_entry r WHERE r.reverses_id = le.id)
  ), settled AS (
    SELECT COALESCE(SUM(amount_paise), 0)::bigint AS s
    FROM ledger_entry st
    WHERE st.worker_id = p_worker AND st.wage_period = p_period
      AND st.account_type = 'WORKER_WAGE_PAYABLE' AND st.direction = 'DR'
      AND st.source_type <> 'reversal'
      AND st.effective_date <= p_as_of
      AND NOT EXISTS (SELECT 1 FROM ledger_entry r WHERE r.reverses_id = st.id)
  )
  SELECT (SELECT employer_id FROM acc GROUP BY employer_id ORDER BY count(*) DESC LIMIT 1),
         COALESCE(SUM(amount_paise), 0)::bigint,
         COALESCE(SUM(amount_paise) FILTER (WHERE flagged), 0)::bigint,
         (SELECT s FROM settled),
         GREATEST(COALESCE(SUM(amount_paise) FILTER (WHERE NOT flagged), 0)
                  - (SELECT s FROM settled), 0)::bigint
  FROM acc;
$$ LANGUAGE sql STABLE;
