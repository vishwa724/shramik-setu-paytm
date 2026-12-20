-- Workers who agreed, earlier, to share their record with the lender.
--
-- SYNTHETIC. The lender sees only workers with CREDIT consent in force, so a
-- lending dashboard with no consents would be empty until the live demo's
-- worker says yes. Twelve real demo workers (every fifth, from SSD-000001)
-- consented by voice two weeks ago. The demo's own worker, SSD-000010, is not
-- among them: their consent is recorded live, on stage. The three padded-muster
-- "workers" (004b) consented too: whoever runs a ghost gang wants the advances.

BEGIN;

INSERT INTO consent_record
  (worker_id, purpose, notice_version, language, granted_at, granted_via, artefact_ref)
SELECT w.id, 'CREDIT', 'CREDIT-SHARE-WITH-LENDER-v1', w.language,
       now() - INTERVAL '14 days', 'VOICE',
       'demo://consent/' || w.shramik_id || '/CREDIT'
FROM worker w
WHERE (w.shramik_id ~ '^SSD-0000[0-9]{2}$' AND substring(w.shramik_id from 5)::int % 5 = 1)
   OR w.shramik_id LIKE 'SSD-9000%';

COMMIT;
