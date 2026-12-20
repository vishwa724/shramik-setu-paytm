# Google Cloud deployment (asia-south1, Mumbai)

Same application as the docker-compose stack; only hosting changes.

| Compose service | Google Cloud |
|---|---|
| db | Cloud SQL for PostgreSQL 16 (`shramik-db`), backups + point-in-time recovery |
| migrate | Cloud Run job `migrate` (ops image, `bash scripts/migrate.sh up`) |
| demo seed | Cloud Run job `seed-demo` (skips if the scenario is present) |
| api | Cloud Run service `shramik-api` (services/core/Dockerfile) |
| dashboard | Cloud Run service `shramik-dashboard` (dashboard.Dockerfile; nginx proxies /v1 and /health to `API_URL`) |
| caddy | not needed: Cloud Run serves HTTPS |
| ledger-check | Cloud Run job `ledger-check`, run hourly by Cloud Scheduler |
| backup | Cloud SQL automated backups |

Secrets (Secret Manager): `database-url` (unix socket form `postgresql://shramik:…@/shramik?host=/cloudsql/<connection-name>`), `jwt-secret`, `otp-pepper`, `db-password`.

Build all images, from the repo root:

    gcloud builds submit --config deploy/gcp/cloudbuild.yaml --region asia-south1 .

Then `gcloud run deploy` each service with the new image, and `gcloud run jobs execute migrate` when migrations change.

Smoke test, with the Cloud SQL Auth Proxy on port 5433 and PGPASSWORD set:

    API=<dashboard URL> DEMO_PSQL="psql -h 127.0.0.1 -p 5433 -U shramik -d shramik" ./scripts/demo-smoke.sh

`nginx.conf.template` is derived from `apps/dashboard/nginx.conf`; keep the CSP and cache rules in step.
