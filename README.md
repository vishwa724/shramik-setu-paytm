# Shramik Setu on Paytm — Paytm Build for India AI Hackathon prototype

Payday advances for migrant construction workers, built on a verified wage
record, moved on Paytm's rails (Payouts out, a UPI Autopay mandate on Payment
Gateway in) and used entirely by voice. Team Pathfinders, theme 7
(Cross-Cutting Plays), Mumbai finale, 20 Dec 2026.

**Live demo** (synthetic data only):

- Worker phone: https://paytm-167-233-75-166.sslip.io/phone/ (sign in as 9000000010; the code is shown on screen)
- Lending dashboard: https://paytm-167-233-75-166.sslip.io (sign in as 9000000201, then open Lending)

**What the AI does:** underwriting from the wage ledger (gradient boosting with
reason codes), a Hindi voice agent that is the only interface (Claude for
dialogue and tool use, Sarvam for speech), and anomaly detection on attendance
(isolation forest) that catches padded musters before they become loans.
Lender, disbursal and UPI Autopay are mocks with the same shape as the real
flows. Plan, scope and build log: [docs/PAYTM_PROTOTYPE_PLAN.md](docs/PAYTM_PROTOTYPE_PLAN.md).

**New for the prototype:** `services/core/src/advance` (offers, key fact
statement, consent, accept, mock rails, payday, lending book),
`services/core/src/agent` (the voice agent), `services/core/src/voice`,
`services/risk` (the two models), `apps/worker-phone`, the dashboard's Lending
page, and migrations 017–019.

Run it locally: `./scripts/paytm-dev.sh risk`, `./scripts/paytm-dev.sh api`,
`./scripts/paytm-dev.sh dashboard` (needs `ANTHROPIC_API_KEY` and
`SARVAM_API_KEY` in the environment). Deploy: `scripts/deploy/paytm-deploy.sh`.

---

# Shramik Setu OS

The system of record for contract and migrant labour in India.

One verified worker identity. One immutable wage ledger. One compliance file.
Portable across employers, states and years.

---

## Demo scenarios (all data synthetic)

1. **Construction:** a principal employer, a contractor and a sub-contractor,
   two sites in Delhi-NCR, 60 workers (`db/seed/demo/001`–`007`).
2. **Fuel outlets:** a synthetic oil marketing company as principal employer,
   two company-owned outlets in Delhi, a forecourt service contractor and 12
   attendants on shifts, including 12-hour shifts with overtime
   (`db/seed/demo/008_fuel_outlets.sql`). Minimum-wage rates are placeholders.

## Status

**Phase 1, through Sprint 8.** A customer can be onboarded, workers enrolled
and paid into a verifiable ledger, statutory registers generated, and codes
delivered by SMS or voice in the worker's own language — all through the API.
The supervisor app and payout workflows are still ahead.

| Component | State |
|---|---|
| Schema — organisations, sites, workers, identity, consent | ✅ Built |
| Minimum-wage engine, effective-dated with citations | ✅ Built |
| Attendance, partitioned, offline-aware, anomaly flagging | ✅ Built |
| **Wage ledger — append-only, double-entry, hash-chained** | ✅ Built |
| Audit log and role grants | ✅ Built |
| Invariant suite | ✅ **32/32 passing** |
| Idempotency store | ✅ Built |
| **Core service** — workers, attendance, ledger API | ✅ Built |
| **OTP authentication** — no passwords | ✅ Built |
| **RBAC + contractor-chain scoping** | ✅ Built |
| **Onboarding** — org, site, gang, deployment | ✅ Built |
| **Statutory registers** — derived from the ledger | ✅ Built |
| Inspection links | ✅ Built |
| **OTP delivery** — SMS + voice, in six languages | ✅ Built |
| Integration suite | ✅ **83/83 passing** |
| Supervisor Android app | ⬜ Not started |
| Supervisor Android app | ⬜ Not started |
| Payout workflows (Temporal) | ⬜ Not started |

---

## Quick start

Requires PostgreSQL 14+ and Node 22+. No PostGIS, no Docker.

```bash
./scripts/db.sh reset && ./scripts/db.sh seed && ./scripts/db.sh test
```

Expected output ends with `32 | 0 | 32`. The suite is re-runnable and refuses
to run against a database not named `*_dev`, `*_test` or `*_local`.

```bash
./scripts/db.sh verify   # verify the ledger hash chain
./scripts/db.sh psql     # open a shell on the dev database
```

Then the service:

```bash
cd services/core && npm install && npm test
```

17 integration tests, run against a real `shramik_test` database rebuilt from
migrations — not a mock. Mocking the database would test nothing that matters,
because the guarantees live in PostgreSQL.

```bash
npm run start:dev   # http://localhost:3000/health
```

## API surface (current)

| Method | Path | Auth | Notes |
|---|---|---|---|
| `POST` | `/v1/auth/otp` | public | Request a code. Rate limited, no enumeration. |
| `POST` | `/v1/auth/verify` | public | Exchange a code for tokens |
| `POST` | `/v1/auth/refresh` | public | Rotates; reuse revokes the family |
| `POST` | `/v1/auth/logout` | public | Revokes the session family |
| `GET` | `/v1/auth/me` | any | Current principal |
| `POST` | `/v1/workers` | supervisor+ | Enrol; worker + consent written atomically |
| `GET` | `/v1/workers/:id` | scoped | 403 if outside your chain |
| `GET` | `/v1/workers` | scoped | Cursor paginated, chain-filtered |
| `POST` | `/v1/attendance` | supervisor+ | Mark one day; accrues wages |
| `POST` | `/v1/attendance/bulk-sync` | supervisor+ | Offline batch, ≤500 events, `207` per-item |
| `POST` | `/v1/attendance/:id/worker-confirmation` | scoped | Worker confirms or disputes |
| `GET` | `/v1/attendance/headcount/:siteId` | scoped | Live site headcount |
| `GET` | `/v1/ledger/workers/:id/balance` | scoped | Derived, never stored |
| `GET` | `/v1/ledger/entries` | scoped | Full append-only history |
| `POST` | `/v1/ledger/groups/:id/reverse` | compliance+ | The only correction path |
| `POST` | `/v1/organisations` | platform / employer | Principal employer is platform-only |
| `GET` | `/v1/organisations` | scoped | Your chain only |
| `POST` | `/v1/projects` | employer+ | |
| `POST` | `/v1/sites` | employer+ | Geo-fence as a coordinate ring |
| `GET` | `/v1/sites` | scoped | Employer's own, or engaged via a gang |
| `POST` | `/v1/gangs` | employer / contractor | The engagement record |
| `POST` | `/v1/deployments` | supervisor+ | Minimum wage enforced here |
| `POST` | `/v1/deployments/:id/end` | supervisor+ | |
| `GET` | `/v1/compliance/registers` | scoped | JSON, CSV or printable HTML |
| `POST` | `/v1/compliance/inspection-links` | compliance+ | Max 7 days, token shown once |
| `GET` | `/v1/compliance/inspect` | token | Unauthenticated, counted, single site |
| `GET` | `/health`, `/health/ledger` | public | Chain integrity |

All mutations require `Idempotency-Key`. A retry returns the original result;
the same key with a different body is rejected as a client bug.

Authentication is OTP to a mobile number — no passwords. On a shared site
handset a password is shared within a week, which makes the audit trail lie
about who marked attendance. See `docs/adr/0004-otp-only-authentication.md`.

**Scoping fails open when omitted.** Three cross-tenant holes were found during
implementation, one of which allowed writing wage entries against another
employer's worker. Every endpoint touching worker, attendance, deployment, site
or ledger data must have a cross-tenant test — see
`docs/adr/0005-organisation-scoping.md`.

### Delivery: voice is not a fallback

Codes go by SMS or by voice call, in Hindi, Bhojpuri, Maithili, Bengali, Odia
or English. **Voice is the first choice for Bhojpuri and Maithili speakers**,
not a degraded path — a large share of this workforce cannot read an SMS in any
script, so treating voice as a fallback would exclude them by default.

The voice script says the digits one at a time and repeats the whole code,
because a listener on a noisy site gets one chance at it.

Failure in either direction falls back to the other channel, and the response
reports which channel actually carried it. Every attempt is recorded in
`otp_delivery`; `otp_delivery_health` gives per-hour success by channel, since
a silent SMS failure on one carrier looks identical to workers refusing to use
the app.

**Production rails.** The console provider refuses to run when
`NODE_ENV=production` — logging codes where nobody reads them would mean nobody
can log in and nothing looks broken. MSG91 refuses to send against an
unregistered DLT template, because carriers drop those silently. Both are
verified by test.

---

## Why the database carries this much logic

Most of the rules below could live in application code. They deliberately do
not. The wage ledger is the artefact this company would one day be audited on
and that a court would be asked to accept. Guarantees that matter that much
belong where no ORM, no migration, no rushed hotfix and no direct `psql`
session can quietly bypass them.

The six ledger rules, all enforced by PostgreSQL:

1. **Double entry** — every event writes balanced debits and credits, asserted
   at `COMMIT` by a deferred constraint trigger.
2. **Append only** — `UPDATE` and `DELETE` are `DO INSTEAD NOTHING` rules
   *and* revoked grants. Belt and braces, because someone will eventually try
   both.
3. **Reversals, never edits** — a wrong entry is reversed by a new entry that
   cites it. The wrong entry stays visible permanently. That is the point.
4. **Hash chain** — each entry hashes the previous over a canonical payload.
   `verify_ledger_chain()` detects any tampering, including tampering done by
   someone who disabled the rules first. The suite proves this.
5. **Sourced** — every entry cites the event that produced it. No orphans.
6. **Derived balances** — balances are computed from entries, never stored as
   mutable state, always reconstructible.

Money is **integer paise** (`bigint`) everywhere. Never a float, never
`numeric` for arithmetic. This is the most common cause of financial data
corruption in Indian fintech and it is entirely avoidable.

---

## Guarantees the schema makes

Each of these is proven by a test in `db/test/001_invariants.sql`:

| Guarantee | Mechanism |
|---|---|
| A worker under 18 cannot be enrolled | `CHECK` constraint on date of birth |
| A wage below the notified state minimum cannot be agreed | `BEFORE INSERT` trigger, hard block |
| A worker cannot be deployed to two sites at once | `EXCLUDE USING gist` on overlapping date ranges |
| Attendance cannot be recorded twice for one day | `UNIQUE (deployment_id, work_date)` |
| A full Aadhaar number cannot be stored | `CHECK (length(masked_number) <= 4)` |
| Employment consent never implies insurance consent | one row per `(worker, purpose)` |
| Consent cannot be deleted, only revoked | `DO INSTEAD NOTHING` delete rule |
| A worker cannot have two primary bank accounts | partial unique index |
| Ledger entries cannot be altered or removed | rules plus revoked grants |
| Tampering is detectable even by a privileged actor | hash chain verification |
| A generated register cannot be rewritten | `DO INSTEAD NOTHING` rules |
| An inspection link cannot outlive 7 days | `CHECK` on the expiry window |

### Anomalies flag; they never block

An attendance record outside the geo-fence, with a failed liveness check, or
synced four days late is **still recorded** and still accrues wages. It carries
a flag for human review.

A system that refuses to record attendance because GPS drifted is abandoned by
day three. A system that withholds a day's wages because a selfie failed has
inverted its own purpose — and that story writes itself in a newspaper. Detect
asynchronously; never punish the worker for the tooling.

---

## Layout

```
db/
  migrations/   001 enums · 002 orgs+sites · 003 workers+consent
                004 minimum wage+deployment · 005 attendance · 006 ledger
                007 audit+roles · 008 idempotency · 009 auth
                010 compliance registers · 011 otp delivery
  seed/         reference data (minimum wage rates)
  test/         invariant suite (32 checks)
services/core/  NestJS service
  src/common/     money, RFC 9457 problems, zod pipe, row helpers
  src/db/         pg pool, transactions, idempotency
  src/workers/    enrolment, duplicate detection
  src/attendance/ mark, offline bulk sync, worker confirmation
  src/ledger/     balances, entries, reversal
  src/auth/       OTP, tokens, rotation
  src/authz/      guards, decorators, contractor-chain scoping
  src/delivery/   SMS + voice providers, templates, fallback
  src/onboarding/ organisation, site, gang, deployment
  src/compliance/ statutory registers, inspection links
  test/           83 integration tests
docs/adr/       architecture decision records
scripts/
  db.sh              database lifecycle
  provision_remote.sh remote dev database (guards against trading hosts)
```

---

## ⚠ Before any pilot

- **The seeded minimum wage rates are placeholders.** Every row in
  `db/seed/001_minimum_wage_rates.sql` is marked
  `PLACEHOLDER-VERIFY-BEFORE-USE`. Replace with current notified rates and
  real notification references before a single rupee is computed. Rates revise
  twice yearly with VDA and differ by state, zone, scheduled employment and
  skill grade.
- **Two legal opinions gate the pilot**, per
  `04_REGULATORY_AND_COMPLIANCE.md`: co-employment status, and the
  payments structure. Neither is a technical question.
- **The platform never holds funds.** `ESCROW_FUNDED` is a *mirror* of a
  partner-held balance. RBI's Payment Aggregator Directions 2025 bar a
  marketplace from being a payment aggregator.

---

## Reference

Business and regulatory context lives in
`../Shramik_Setu_OS_ULTIMATE_MASTER_PACK/11_Master_Plan_2026/`:

| Document | Contents |
|---|---|
| `01_BUSINESS_PLAN.md` | Market, model, unit economics, risk register |
| `02_PRODUCT_REQUIREMENTS.md` | Personas, R1/R2/R3 scope |
| `03_TECHNICAL_ARCHITECTURE.md` | Stack, data model, integrations |
| `04_REGULATORY_AND_COMPLIANCE.md` | Labour Codes, DPDP, RBI, IRDAI |
| `05_DEVELOPMENT_PLAN.md` | Phases, sprints, budget |
| `openapi_v2.yaml` | API contract — 33 paths, 48 schemas |
