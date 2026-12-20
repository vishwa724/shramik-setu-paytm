-- Grievances, in the states a demonstration has to be able to show.
--
-- Deterministic like the rest of the demo data: worker selection is keyed on
-- shramik_id, never on random() or a generated uuid, so the same names appear
-- in rehearsal and in the room.
--
-- The set is chosen to show the disclosure rule working in both directions.
-- One complaint the contractor cannot see, one the employer has directed to
-- him, one resolved with a reason, and one the worker withdrew himself. A
-- queue of identical open complaints would demonstrate nothing.

BEGIN;

DO $$
DECLARE
  v_employer uuid := '11111111-0000-0000-0000-000000000001';
  v_admin    uuid;
  v_seeded   int;
BEGIN
  SELECT count(*) INTO v_seeded
    FROM grievance g JOIN worker w ON w.id = g.worker_id
   WHERE w.shramik_id LIKE 'SSD-%';
  IF v_seeded > 0 THEN
    RAISE NOTICE 'demo grievances already present (%), skipping', v_seeded;
    RETURN;
  END IF;

  SELECT id INTO v_admin FROM app_user
   WHERE organisation_id = v_employer AND role = 'EMPLOYER_ADMIN' LIMIT 1;

  -- Four workers, chosen by position in a stable ordering rather than by id.
  CREATE TEMP TABLE demo_complainants ON COMMIT DROP AS
  SELECT row_number() OVER (ORDER BY w.shramik_id) AS n,
         w.id AS worker_id, d.id AS deployment_id,
         d.site_id, d.contractor_id, s.employer_id
    FROM worker w
    JOIN deployment d ON d.worker_id = w.id AND d.status = 'ACTIVE'
    JOIN site s ON s.id = d.site_id
   WHERE w.shramik_id LIKE 'SSD-%' AND s.employer_id = v_employer
   ORDER BY w.shramik_id
   LIMIT 4;

  INSERT INTO grievance
    (reference, worker_id, deployment_id, site_id, contractor_id, employer_id,
     category, status, description, language, raised_by, raised_channel,
     disclosed_to_contractor, disclosed_at, created_at)
  SELECT
    next_grievance_reference(), c.worker_id, c.deployment_id, c.site_id,
    c.contractor_id, c.employer_id,
    v.category::grievance_category, v.status::grievance_status,
    v.description, v.language, v_admin, v.channel,
    v.disclosed, CASE WHEN v.disclosed THEN now() - v.age + interval '1 day' END,
    now() - v.age
  FROM demo_complainants c
  JOIN (VALUES
    -- Open, and the contractor cannot see it. The state that matters most.
    (1, 'WAGE_NOT_PAID', 'OPEN',
     'Six days worked in the first week of the month and the money has not come. The supervisor says it will come with the next cycle.',
     'bho-IN', 'WORKER_APP', false, interval '3 days'),
    -- Directed to the contractor, who is now expected to answer.
    (2, 'UNEXPLAINED_DEDUCTION', 'IN_PROGRESS',
     'Four hundred rupees was cut and nobody told me what for.',
     'hi-IN', 'IVR', true, interval '9 days'),
    -- Closed properly: a reason the worker can be told.
    (3, 'ATTENDANCE_WRONG', 'RESOLVED',
     'I was marked absent on a day I worked. The gate register shows my name.',
     'mai-IN', 'WORKER_APP', true, interval '21 days'),
    -- Withdrawn by the worker himself, which he is allowed to do and nobody else is.
    (4, 'WAGE_UNDERPAID', 'WITHDRAWN',
     'Paid less than the agreed rate for two days.',
     'hi-IN', 'CALL_CENTRE', false, interval '15 days')
  ) AS v(n, category, status, description, language, channel, disclosed, age)
    ON v.n = c.n;

  -- The history each one would have accumulated. Append-only, so this is the
  -- only chance to write it — which is the point of the table.
  INSERT INTO grievance_event (grievance_id, actor_id, from_status, to_status, note, at)
  SELECT g.id, v_admin, NULL, 'OPEN'::grievance_status, g.description, g.created_at
    FROM grievance g JOIN worker w ON w.id = g.worker_id
   WHERE w.shramik_id LIKE 'SSD-%';

  INSERT INTO grievance_event (grievance_id, actor_id, from_status, to_status, note, at)
  SELECT g.id, v_admin, 'OPEN'::grievance_status, 'IN_PROGRESS'::grievance_status,
         'Directed to the contractor to answer within seven days.',
         g.created_at + interval '1 day'
    FROM grievance g JOIN worker w ON w.id = g.worker_id
   WHERE w.shramik_id LIKE 'SSD-%' AND g.status IN ('IN_PROGRESS', 'RESOLVED');

  INSERT INTO grievance_event (grievance_id, actor_id, from_status, to_status, note, at)
  SELECT g.id, v_admin, 'IN_PROGRESS'::grievance_status, 'RESOLVED'::grievance_status,
         'Gate register checked against the app. The day was worked and has been '
         || 'accrued by a correcting entry. Worker informed by voice call.',
         g.created_at + interval '4 days'
    FROM grievance g JOIN worker w ON w.id = g.worker_id
   WHERE w.shramik_id LIKE 'SSD-%' AND g.status = 'RESOLVED';

  INSERT INTO grievance_event (grievance_id, actor_id, from_status, to_status, note, at)
  SELECT g.id, NULL, 'OPEN'::grievance_status, 'WITHDRAWN'::grievance_status,
         'Withdrawn by the worker: paid in full two days later.',
         g.created_at + interval '2 days'
    FROM grievance g JOIN worker w ON w.id = g.worker_id
   WHERE w.shramik_id LIKE 'SSD-%' AND g.status = 'WITHDRAWN';

  RAISE NOTICE 'seeded % demo grievances', (
    SELECT count(*) FROM grievance g JOIN worker w ON w.id = g.worker_id
     WHERE w.shramik_id LIKE 'SSD-%');
END $$;

COMMIT;
