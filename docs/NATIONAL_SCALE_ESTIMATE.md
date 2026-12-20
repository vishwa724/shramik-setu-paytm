# Resource requirement at national scale

Working paper behind the resourcing slide. Every figure here is an estimate
built from stated assumptions, not a costing. The assumptions are written down
so a ministry can replace them with better ones and rerun the arithmetic.

---

## 1 · Population in scope

Construction first, because it is the largest, most dangerous and least
recorded segment.

| Stakeholder | Indicative number | Basis |
|---|---:|---|
| Workers in scope | **5 crore** | Construction employment is commonly put near 7 crore; 5 crore assumes coverage of organised sites and contractor chains, not self-employed masons |
| Supervisors | **~11 lakh** | At a gang of ~45 workers per supervisor |
| Contractors and sub-contractors | **~6 lakh** | Chains typically two to three deep per site |
| Principal employers | **~60,000** | Developers, infrastructure firms, PSUs, government works departments |
| Compliance officers | **~25,000** | One or more per principal employer |
| Inspectors and welfare-board staff | **~15,000** | State labour departments and BOCW boards |

---

## 2 · Technical load — and why it is smaller than it sounds

The frightening number is attendance marks. The reassuring number is HTTP
requests, and the difference between them is the whole design.

**Marks per day.** 5 crore workers × ~0.8 working-day participation ≈
**4 crore attendance marks per day**.

**Concentration.** Roughly 70% land in the 07:00–09:00 gate window. That is
2.8 crore marks in 7,200 seconds ≈ **~3,900 marks per second at peak**.

**But marks are not requests.** A supervisor marks a whole gang and syncs
once. At ~45 marks per sync, the peak request rate is **~90 writes per
second**, not 3,900. Even allowing for retries, partial syncs and a factor of
five for safety, this is **a few hundred writes per second at national scale**
— an ordinary load for a single well-tuned database cluster.

This is the single most important sizing fact in the proposal. It is a
consequence of the offline-first design, not a coincidence: batching was
adopted because supervisors have no signal, and it happens to collapse the
server-side load by two orders of magnitude.

**Storage.**

| Item | Per year |
|---|---:|
| Attendance events (~4 crore/day × ~1 KB) | ~15 TB |
| Ledger entries (two per accrual, hash-chained) | ~8 TB |
| Indexes, audit log, delivery records | ~10 TB |
| **Raw annual growth** | **~33 TB** |

With monthly partitioning and cold-archival after 24 months, the hot working
set stays under ~70 TB. Nothing here requires exotic infrastructure.

**What is NOT required:**

- **No hardware for workers or supervisors.** The app targets a ₹7,000 Android
  handset the supervisor already owns. There is no device procurement line,
  which is normally the largest cost in a field-data programme.
- **No biometric capture infrastructure.** No scanners, no site terminals.
- **No new inspectorate.** The scheme rides on people already at the site.

---

## 3 · Indicative cost

Annual figures at maturity, in ₹ crore. Ranges reflect genuine uncertainty,
not padding.

| Head | Steady state (₹ cr/yr) | Note |
|---|---:|---|
| Cloud infrastructure (India region, HA + DR) | 8 – 12 | Managed database, compute, storage, backup |
| SMS and voice verification | 5 – 9 | The most volatile line — see §4 |
| Multilingual helpdesk and grievance | 10 – 16 | Six languages; the largest recurring cost |
| Engineering and product (40–60 staff) | 15 – 25 | Build, operate, security |
| Field training and state coordination | 8 – 14 | Supervisor onboarding, contractor liaison |
| Assurance, audit, independent evaluation | 3 – 5 | Including third-party security review |
| **Steady-state total** | **≈ 50 – 80** | |

**Rollout, non-recurring:**

| Phase | ₹ crore | Covers |
|---|---:|---|
| Phase 1 — one corridor, 6 months | 15 – 25 | Pilot operations, integration, evaluation |
| Phase 2 — central works + willing states | 70 – 110 | Scale-up, welfare board and insurer integration |
| Phase 3 — national | 120 – 180 | Full state coverage, statutory integration |

---

## 4 · Where the estimate is most likely to be wrong

Stated so a reviewer can attack the right numbers.

**Verification volume.** Costed at ~23 crore verification messages a year. If
workers check their wages far more often than assumed — which would be a
success, not a failure — this line could double. Voice calls cost several
times an SMS, and voice is the *preferred* channel for the least literate
users, so adoption success drives cost up. Mitigation: in-app checks that need
no new verification, and rate limits already built.

**Helpdesk.** Sized at industry norms for a population of this size. It is the
line most sensitive to design quality: every avoidable confusion becomes a
call in six languages, seven days a week. It could plausibly be half or double.

**Coverage assumption.** 5 crore workers assumes contractor chains on
organised sites. Extending to self-employed and household construction labour
would raise the population materially without changing the technical
architecture.

**What is unlikely to be wrong:** the infrastructure line. The load is
genuinely modest for the reason set out in §2, and cloud pricing at this scale
is well understood.

---

## 5 · The comparison that matters

At **₹50–80 crore a year for 5 crore workers**, the scheme costs roughly
**₹10–16 per worker per year** — about the price of a cup of tea, annually,
per worker brought into a verifiable record.

For context, this is a small fraction of the cess already collected from
construction projects for exactly this population, much of which State Welfare
Boards have been unable to disburse — because they cannot identify who worked
where. The scheme is not a new claim on the exchequer so much as the missing
instrument for spending money already collected.

That framing should be verified against current CAG observations and ministry
replies before it is used in a submission.
