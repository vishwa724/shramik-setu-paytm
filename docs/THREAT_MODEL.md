# Threat model

Written to be handed to whoever does the independent review, so their first
day is spent testing claims rather than reconstructing them.

Scope: the API, the database, the two clients and the deployment. Not the
physical security of a site office, and not the honesty of the people using
the system — that second one is addressed by design rather than by controls,
and §4 says how.

---

## 1 · What is actually worth attacking

Ranked by what the attacker gets, not by how clever the attack is.

| # | Goal | Why somebody wants it | Worst case |
|---|---|---|---|
| T1 | **Make a worker's day disappear** | A contractor who does not pay for days that were never recorded | The system becomes the paper register it replaced, with better typography |
| T2 | **Invent days that were not worked** | Ghost workers: wages drawn for people who do not exist | Public money to a fictitious muster |
| T3 | **Read another employer's workforce** | Commercial intelligence; poaching; knowing a rival's exposure | The multi-tenancy guarantee fails and no employer can be asked to use it |
| T4 | **Find out who complained** | A contractor identifying the worker who raised a grievance | Workers stop complaining; the mechanism becomes a list of people to punish |
| T5 | **Alter history after the fact** | Cleaning up a record before an inspection | The tamper evidence is gone and nobody can tell |
| T6 | **Harvest identity data** | Crores of names, mobiles, home districts | A DPDP breach and a population that is already easy to exploit |
| T7 | **Impersonate a worker** | Draw somebody else's wages | Direct theft from the poorest party in the system |

---

## 2 · What stands in the way today

| Threat | Control | Where it lives | Tested by |
|---|---|---|---|
| T1 | Append-only ledger; `DO INSTEAD NOTHING` rules on UPDATE and DELETE | Database, migration 006 | SQL invariants; the restore rehearsal re-checks it after every restore |
| T1 | The worker's own confirmation — a counter-record the contractor does not control | `attendance_event.worker_confirmed`, R10 | `attendance.spec.ts` |
| T1 | Offline queue never discards a mark; being out of signal does not consume the retry budget | `attendance_queue.dart` | 13 queue tests |
| T2 | Geofence and timing anomaly flags, computed by trigger, not by the caller | Migration 005 | SQL invariants |
| T2 | Contractor capture-rate scoring — a contractor who stops recording is visible | `contractor_compliance_score` | `compliance.spec.ts` |
| T3 | Scope filter compiled into every query; fails **closed** (`FALSE`, not omitted) | `ScopeService.sqlFilter` | 6 cross-tenant integration tests |
| T3 | Idempotency replay is scoped to the actor that created the key | `DbService.withIdempotency` | `attendance.spec.ts` — a rival supervisor is refused |
| T4 | Disclosure gate: the contractor sees a grievance only when directed; 404 not 403 | `GrievanceService.visibilityClause` | `grievance.spec.ts` |
| T5 | Hash chain over every ledger entry; verified nightly by `ledger-check` | Migration 006 | Chain integrity across many writes |
| T6 | No Aadhaar number stored — at most masked last four, constrained to 4 chars | Migration 003 | `CHECK (length(masked_number) <= 4)` |
| T6 | Consent recorded per purpose; bundled consent refused | Migration 003 | `workers.spec.ts` |
| T7 | One-time codes only; no password exists to steal or reuse | `auth` module | `auth.spec.ts` |
| T7 | **No face recognition as the attendance gate** — see §4 | By omission | — |

---

## 3 · Where I would attack it, if it were not mine

Given to the reviewer as a starting list rather than as reassurance.

1. **The demo login block.** `DEMO_LOGIN_PREFIX` returns verification codes in
   the API response. It is off by default, requires six digits, disables itself
   on a malformed value and warns at boot — and it is still a code path that
   bypasses code delivery. **It is currently enabled on the demonstration
   host.** First thing I would test.
2. **The inspection link.** Unauthenticated by design; the token *is* the
   authorisation. Check expiry, revocation, scope to a single site, and whether
   the token leaks in a referrer or a log.
3. **Idempotency keys.** They are content-derived on the client. Check whether
   a crafted key can replay another caller's batch, or collide across tenants.
   *Following this line found one: the replay path compared the key, the
   endpoint and the body hash but not the actor, so a second caller presenting
   the same key and body was served the first one's cached response — including
   their attendance event ids. Fixed, with a test that has a rival supervisor
   try it. Worth re-testing rather than taking on trust.*
4. **The scope filter.** Every new endpoint has to remember it. Grep for a
   query that builds SQL without `sqlFilter` — that is the shape of the bug.
5. **Savepoint handling in `bulkSync`.** Recently changed. A partial failure
   must roll back exactly one item; check that a poisoned item cannot commit
   another's work or abort the batch.
6. **Object storage for grievance audio.** Referenced by key. Check the keys
   are unguessable and that fetching one is authorised and audited.
7. **The ombudsman role.** The single deliberate exception to tenancy. Confirm
   every such access is audit-logged and that the role cannot be self-granted.

---

## 4 · Two deliberate refusals

Both are decisions rather than gaps, and a reviewer should push on them.

**No face recognition as the attendance gate.** The rural employment
guarantee's mandatory facial authentication has produced documented exclusion —
workers unable to mark attendance because a camera would not recognise a
weathered face in poor light. A biometric gate converts a technical failure
into a lost day's wage, most often for the oldest and poorest. It is the wrong
control for T7 and its harms exceed the fraud it prevents.

**The platform never holds a worker's money.** It records what is owed and what
was paid. This removes the most attractive reason to attack it, and it is why
the system needs no payment licence.

---

## 5 · What is NOT covered, and should be before a pilot

- **No independent penetration test.** This document exists to make one
  efficient; it is not a substitute for one.
- **No secrets management.** Environment variables and a `.env` on the host.
  No rotation, no vault, no audit of who read them.
- **No rate limiting at the edge.** OTP requests are limited in the
  application, which protects the SMS budget and not the API.
- **Backups are on the same host.** They survive a bad migration, not the loss
  of the machine.
- **No log aggregation or alerting** beyond the ledger check and OTP delivery
  health. An attack in progress would currently be noticed late or not at all.
- **The dependency tree is large** and unaudited. No SBOM, no scanning.

---

## 6 · The honest summary

The controls that matter most — tenancy isolation, the append-only ledger, the
disclosure gate, no Aadhaar at rest — are enforced in the database or in one
place in the code, and each has tests that try to break it. The controls that
are missing are operational rather than architectural: secrets handling, edge
rate limiting, off-host backups, and observability.

That is the right way round for a system at this stage, and it is the reason a
pilot is defensible and a rollout is not yet.
