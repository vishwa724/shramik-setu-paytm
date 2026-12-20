-- Seed — statutory minimum wage rates
--
-- ⚠ THESE ARE ILLUSTRATIVE PLACEHOLDER VALUES ⚠
--
-- Do NOT run a pilot against these figures. Minimum wages are revised twice
-- yearly with the Variable Dearness Allowance and differ by state, zone,
-- scheduled employment and skill category. Before any live use, replace
-- every row with the current notified rate and record the real notification
-- reference, date and source URL in the citation columns.
--
-- The citation columns are not decoration: an inspector will ask which
-- notification a figure comes from, and answering instantly is worth more
-- than the figure itself.
--
-- Owner: whoever holds the compliance brief. Review each April and October.

BEGIN;

INSERT INTO minimum_wage_rate
  (state, zone, scheduled_employment, skill_grade,
   daily_rate_paise, monthly_rate_paise,
   effective_from, notification_ref, notification_date, source_url)
VALUES
  -- Delhi ─────────────────────────────────────────────────────────
  ('DL','DEFAULT','CONSTRUCTION','L0',  69500,  1807000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),
  ('DL','DEFAULT','CONSTRUCTION','L1',  76600,  1993000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),
  ('DL','DEFAULT','CONSTRUCTION','L2',  84300,  2192000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),
  ('DL','DEFAULT','CONSTRUCTION','L3',  92800,  2413000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),

  -- Haryana — zoned. Gurugram sits in the higher-rate zone.
  ('HR','A','CONSTRUCTION','L0',  46200, 1201000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),
  ('HR','A','CONSTRUCTION','L1',  48500, 1261000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),
  ('HR','A','CONSTRUCTION','L2',  50900, 1323000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),
  ('HR','A','CONSTRUCTION','L3',  53400, 1388000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),

  -- Warehousing carries a different schedule from construction.
  ('HR','A','WAREHOUSING','L0',   44800, 1165000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),
  ('HR','A','WAREHOUSING','L1',   47100, 1225000, DATE '2026-04-01',
   'PLACEHOLDER-VERIFY-BEFORE-USE', NULL, NULL),

  -- A superseded Delhi row, to exercise effective-dating.
  ('DL','DEFAULT','CONSTRUCTION','L0', 66800, 1737000, DATE '2025-10-01',
   'PLACEHOLDER-SUPERSEDED', NULL, NULL)
ON CONFLICT DO NOTHING;

-- Close the superseded row so it does not overlap the current one.
UPDATE minimum_wage_rate
   SET effective_to = DATE '2026-04-01'
 WHERE notification_ref = 'PLACEHOLDER-SUPERSEDED';

COMMIT;
