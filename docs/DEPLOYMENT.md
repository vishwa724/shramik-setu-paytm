# Deployment

What it takes to run this somewhere real, and what must be true before you do.

---

## Before the first deploy

Four things gate a deployment that touches a real worker. None are technical.

| Gate | Why it blocks |
|---|---|
| **Employment counsel opinion on co-employment** | `04_REGULATORY_AND_COMPLIANCE.md` §7 calls this a stop-work item. Instructing wage payments may make the platform a deemed employer, which would attach wage, PF, ESI and gratuity liability for every worker on it. |
| **Payments structure opinion** | The platform must never hold funds (RBI PA Directions 2025). The tripartite escrow structure needs a lawyer's sign-off before money moves. |
| **DLT template registration** | Transactional SMS in India must match a template registered against your sending entity. Until then `MSG91_AUTH_KEY` set + placeholder template = `DLT_TEMPLATE_MISSING` and **no worker can log in**. The provider fails closed on purpose. |
| **Real minimum wage rates** | Every row in `db/seed/001_minimum_wage_rates.sql` is `PLACEHOLDER-VERIFY-BEFORE-USE`. The floor check is a hard block; seeded with fiction it blocks the wrong things and permits the wrong things. |

---

## Quick start (staging or a demo box)

```bash
cp .env.example .env      # fill in the three required secrets
docker compose up -d
```

The API refuses to boot without `JWT_SECRET` and `OTP_PEPPER`, and compose
refuses to start without `POSTGRES_PASSWORD`. That is deliberate: a default
secret in production is worse than a failed boot.

```bash
openssl rand -base64 48   # for each secret; do not reuse one for both
```

Dashboard lands on `:8080`. Migrations run as their own job before the API
starts, so no replica races another.

---

## Production shape

The compose file is fine for staging. For anything holding real worker data:

**Use a managed PostgreSQL**, not the `db` container. Point-in-time recovery
matters more here than in most systems — the wage ledger is append-only, so a
restore is the *only* way back from a bad write, and there is no `UPDATE` to
undo one with.

**Keep it in India.** `ap-south-1` or equivalent. DPDP data-localisation, and a
prerequisite for any government conversation. Say so on the first slide.

**Run migrations as a pre-deploy job**, exactly as compose does. Never from an
application entrypoint: with two replicas that is two concurrent migration runs
against one database.

**Never point `db.sh reset` at it.** It drops the database. It now refuses any
database not named `*_dev`, `*_test` or `*_local`, but the discipline is to use
`scripts/migrate.sh` everywhere that matters.

### Sizing

The Year 7 projection is ~5 lakh attendance events a day, which is about 6/s
average and ~120/s in the 07:00–09:00 marking burst. That is not demanding.
Two API replicas behind a load balancer and a modest managed Postgres carries
the pilot and well beyond it. Scale on the burst, not the average.

---

## Migrations

```bash
./scripts/migrate.sh status   # what is applied, what is pending
./scripts/migrate.sh up       # apply pending
./scripts/migrate.sh verify   # applied migrations still match the repository
```

Forward-only. Each migration is applied together with its `schema_migrations`
row in **one transaction**, so a migration and the record that it ran cannot
diverge.

**Never edit an applied migration.** `verify` checksums every one and fails the
build if a file changed after it was applied, because at that point the
database and the repository disagree about what the schema is and every future
deploy inherits the divergence. Add a new migration instead.

---

## Operational safety

### The ledger check is not optional

`scripts/ledger-check.sh` verifies the hash chain nightly and posts to
`ALERT_WEBHOOK` on a break. Compose runs it as a service.

A broken chain means either a bug or that somebody edited history. Both are
severity-one, and **neither announces itself** — the whole value of the chain
is that it is checked. If `ALERT_WEBHOOK` is unset the script says so in its
own output, because an alert that reaches nobody is worse than no alert.

**On a break: stop. Do not deploy, do not run a payout.** Establish which
entries diverge (`SELECT * FROM verify_ledger_chain()`) and when, before
anything else.

### Deploy freeze windows

No deploys touching the ledger or payout paths on the **30th–3rd** or
**14th–17th**. Those are wage-period closes. A failed payout run is the single
hardest thing to recover trust from — a worker who was not paid on Tuesday does
not care why.

### What to watch

| Signal | Where | Why |
|---|---|---|
| Ledger chain breaks | `verify_ledger_chain()` | Tamper evidence has failed |
| OTP delivery success by channel | `otp_delivery_health` view | A silent SMS failure on one carrier looks exactly like workers refusing to adopt the app |
| Unreviewed anomaly flags | `/v1/compliance/flagged` | A flag nobody reviews means the fraud detection is decorative |
| Attendance capture rate | contractor scorecard | The leading indicator of whether the product is being used at all |
| API `p95` on `/v1/attendance` | logs | The supervisor marks 48 workers in three minutes or he stops |

### Retention

`ledger-check.sh` also purges expired OTP challenges, dead refresh tokens and
old idempotency keys. Those are not evidence. The ledger, consent records, audit
log and generated registers are — **nothing purges them**, by design.

---

## Secrets

| Variable | Required | Notes |
|---|---|---|
| `JWT_SECRET` | yes | Service refuses to boot without it in production |
| `OTP_PEPPER` | yes | HMAC key for OTP hashes. Rotating it invalidates live codes only — stored hashes are one-way, so rotation is safe but forces every in-flight login to be re-requested |
| `POSTGRES_PASSWORD` | yes | |
| `MSG91_*`, `EXOTEL_*` | for real users | Blank means no code is delivered. The console provider **refuses to run** when `NODE_ENV=production`, so codes are never written to a log where nobody reads them |
| `ALERT_WEBHOOK` | strongly | Where the ledger alarm goes |

Use your platform's secret store. None of these belong in the repository, and
`.env` is gitignored.

---

## The supervisor APK

CI builds an unsigned release APK and uploads it as an artifact. For a pilot:

1. Generate an upload keystore and keep it somewhere you will still have it in
   three years — losing it means a new package name and a reinstall on every
   supervisor's phone.
2. Set `API_BASE_URL` in `app/build.gradle.kts` to the deployed API. It
   currently points at `10.0.2.2:3000`, the emulator's host loopback.
3. Sideload for a pilot; Play Store internal testing once there is more than one
   site.

---

## CI

Five jobs on every push: schema and ledger invariants, core service, dashboard,
Android, and container builds. Notable checks beyond the test suites:

- **Migrations must be idempotent.** A second `up` must report "already up to
  date". Before the runner existed this failed on the first `CREATE TYPE`,
  which meant no database could be upgraded.
- **No applied migration was edited.**
- **Bundle budgets.** 400 KB for the dashboard JS, 25 MB for the APK. The
  supervisor pays for the download; the site office is on a tethered phone.

---

## What is NOT here yet

Named plainly rather than discovered later:

- **No Terraform.** The architecture doc specifies it. Compose is not
  infrastructure-as-code, and a hand-built staging box is a box nobody can
  rebuild.
- **No TLS.** nginx serves plain HTTP and expects a load balancer or proxy in
  front to terminate. Do not expose it directly.
- **Backups: daily, verified, and rehearsed** — see docs/RUNBOOK_RESTORE.md.
  What is still missing is point-in-time recovery and off-host copies: a daily
  dump means up to twenty-four hours of loss, and a volume on the same machine
  survives a bad migration but not the machine.
- **No log aggregation, no metrics, no tracing.** The architecture doc calls
  for OpenTelemetry and Sentry. Today the only observability is
  `otp_delivery_health` and the ledger check.
- **No rate limiting at the edge.** OTP requests are limited in the
  application, which protects the SMS budget but not the API.
- **No staging environment.** There is nowhere to rehearse a deploy.
