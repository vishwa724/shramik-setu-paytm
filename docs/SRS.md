# Software requirements, derived from the concept paper

The concept paper is now the specification. Every claim it makes to the
Prime Minister's Office is a commitment, and this document turns each one into
a requirement with an honest status.

Status is deliberately unkind. **Built** means it exists and is tested.
**Partial** means the server can do it and no one can reach it. **Not built**
means the paper claims it and nothing behind it exists yet.

---

## 1 · Stakeholders and their surfaces

The paper commits to a role-based mobile application for the field roles and a
web console for the desk roles.

| Role | Surface | Why that surface |
|---|---|---|
| Worker | Mobile + voice | Owns a handset sometimes, literacy rarely. Voice is the fallback that actually reaches him. |
| Supervisor | Mobile | Stands at a gate with no signal. |
| Contractor | Mobile + web | Field during the day, desk for compliance. Both exist. |
| Principal employer | Web | Never leaves a desk. |
| Compliance officer | Web | Works a queue on a large screen. |
| Inspector | Web, no account | Arrives unannounced with only a link. |
| IT administrator | Web | Manages users and organisations. |

---

## 2 · Requirements traced to the paper

### Enrolment and engagement

| # | Requirement | Paper | Status |
|---|---|---|---|
| R1 | Enrol a worker with consent, linked to national identity; never store an Aadhaar number | Slide 7 | **Built** |
| R2 | Record consent separately per purpose; refuse bundled consent | Slide 7, primer §5 | **Built** |
| R3 | Record an engagement with site, trade, zone, skill grade and agreed wage | Slide 7 | **Built** |
| R4 | Refuse an engagement below the notified minimum wage | Slide 9 | **Built** |
| R5 | Snapshot the applicable minimum wage onto the engagement | Slide 9 | **Built** |
| R6 | Load and cite real notified wage rates | Slide 27 | **Not built** — placeholders |

### Attendance

| # | Requirement | Paper | Status |
|---|---|---|---|
| R7 | Mark a gang at the gate in about three minutes | Slide 7 | **Built** (Kotlin + Flutter) |
| R8 | Work fully offline; queue and sync; never lose a mark | Slides 7, 14, 21 | **Built** (Kotlin + Flutter, 13 tests each) |
| R9 | A failure delays a record rather than erasing a day | Slide 14 | **Built** (Kotlin + Flutter) |
| R10 | Worker confirms his own attendance | Slide 14 | **Built** — `GET /v1/attendance/my-days` and the worker's *My days* tab |
| R11 | Flag geofence and timing anomalies automatically | Slides 21, 14 | **Built** |
| R12 | Never use face recognition as the attendance gate | Slides 21, 14 | **Built** by omission — must stay that way |

### Wages and the ledger

| # | Requirement | Paper | Status |
|---|---|---|---|
| R13 | Accrue wages from attendance; never compute on the device | Slide 7 | **Built** |
| R14 | Append-only ledger; no update or delete, enforced by the database | Slides 9, 21 | **Built** |
| R15 | Hash-chain every entry; verify on a schedule and alert on a break | Slide 21 | **Built** |
| R16 | Money as integer paise, double-entry, derived balances | Annexe | **Built** |
| R17 | Publish the chain root to a public blockchain daily | Slide 21 | **Not built** — proposed |
| R18 | Worker sees earned, deductions, advances and net owed | Slide 7 | **Built** (Kotlin + Flutter) |

### Compliance and the State

| # | Requirement | Paper | Status |
|---|---|---|---|
| R19 | Generate statutory registers from the ledger | Slide 7 | **Built** |
| R20 | Rank contractors on evidence they cannot self-report | Slide 6 | **Built** (web + Flutter) |
| R21 | Review queue with explanations for each flag | Slide 21 | **Built** (web + Flutter) |
| R22 | Time-limited inspection link needing no account | Slide 6 | **Built** |
| R23 | Administer users and roles within one's own organisation | Slide 6 | **Built** |
| R24 | Supply welfare boards with identifiable beneficiaries per site and period | Slide 10 | **Built** — `GET /v1/welfare/beneficiaries` |
| R25 | Produce evidence for an accident or death claim | Slides 10, 5 | **Built** — `GET /v1/welfare/claims/:workerId`, hashed and audit-logged |

### Access and reach

| # | Requirement | Paper | Status |
|---|---|---|---|
| R26 | No passwords; one-time codes by SMS and voice | Annexe | **Built** |
| R27 | Six languages including Bhojpuri and Maithili | Slide 20 | **Built** — 117 strings × 6 languages; **needs native review before a pilot** |
| R28 | Voice channel: ask what is owed, by telephone | Slide 22 | **Not built** — separate system exists, unintegrated |
| R29 | Outbound call at wage-period close | Slide 22 | **Not built** |
| R30 | Grievance registered by voice, in the language spoken | Slide 22 | **Partial** — grievances built end to end in six languages; the *voice* path awaits R28 |
| R31 | Portable signed credential of work history | Slide 21 | **Not built** — proposed |

### Platform

| # | Requirement | Paper | Status |
|---|---|---|---|
| R32 | Android application | Slide 20 | **Built** (Kotlin; Flutter replacement at supervisor + worker parity) |
| R33 | iOS application | "mobile applications" | **Partial** — builds (17.4 MB); **signing and TestFlight need an Apple Developer account** |
| R34 | Web console | Slide 20 | **Built** (React) |
| R35 | Hosted, TLS, India region for production | Slide 19, primer | **Partial** — hosted with TLS, currently in Europe |

---

## 3 · The honest summary

*Revised 23 August 2026, after steps 1–8 of the build order.*

Twenty-seven of thirty-five requirements are built and tested. Three are
partial. Five are not built.

**R10 is now closed**, and it was the one that mattered most, because the paper
cites it as the defence against exactly the failure the rural employment
guarantee is suffering. Closing it needed server work as well as an interface:
there was no way for a worker to *see* his own days, only to answer about a day
whose id he had somehow obtained. `GET /v1/attendance/my-days` reads the worker
id from the token, so the route has no identifier in it for anyone to
substitute. Five integration tests cover it, including a supervisor being
refused and a check that every returned day belongs to the caller.

Step 4 added no new requirements. It put three that were already built —
the site view, the contractor scorecard and the flag review queue — onto the
phone, where a contractor and a site engineer actually are. Nothing there
filters by role in the client: the same three calls return different data to a
contractor and to a principal employer because the server decides, and a
client-side filter would not be a guarantee.

**R27 is now built, with one caveat that must not be lost.** The interface
carries 117 strings in Hindi, Bhojpuri, Maithili, Bengali, Odia and English,
and a test asserts that no language is missing a string, has left one in
English, or has dropped a placeholder — because none of those failures crashes
anything. They just quietly render English at a worker who cannot read it.

The caveat: **the five translations have not been reviewed by native
speakers.** They are careful, they are consistent with the SMS and voice
templates already in the repository, and they are not a substitute for someone
who speaks Maithili reading the sentence about disputing a day's wage. That
review is a prerequisite for a pilot, not a nicety, and it is cheap.

One framework limitation is worth stating plainly to anyone technical who
asks. Flutter ships its own localisations for Hindi, Bengali and Odia, and not
for Bhojpuri or Maithili — precisely the two this project exists to serve. The
app's own strings are in those languages; a small number of framework-supplied
controls fall back to Hindi. See `lib/l10n/fallback_localizations.dart`.

**Grievances (R30) are built end to end** — schema, service, API, app, six
languages, twenty integration tests. The design question that mattered was not
storage but visibility: a worker's grievance is usually *about* the contractor
who employs him, so a complaints box the accused reads first is a list of
people to punish. A grievance therefore reaches the principal employer and the
ombudsman immediately, and the contractor sees it only once someone deliberately
directs it to them. A contractor querying a grievance he has not been shown gets
404, not 403 — otherwise "exists but hidden from you" is itself the disclosure.
The history is append-only at the database level, on the same device as the
ledger, and a test proves it survives a direct `UPDATE` and `DELETE`.

R30 stays **partial** rather than built because the paper says *by voice*. The
schema and the API accept a recording with no words at all; nothing yet records
one. That arrives with R28.

**iOS now builds** — 17.4 MB, unsigned, Xcode 26.6. Signing, a provisioning
profile and TestFlight all need an Apple Developer account, which is the one
thing here that cannot be produced from this repository.

**Welfare and claims (R24, R25) are built.** Two problems with one cause: a
board cannot pay a benefit to a worker it cannot identify, and a family making
a death claim has to prove employment against an employer with every reason to
forget. Both are answered by a record that already existed — neither endpoint
creates any new data.

Two restraints in that work are deliberate and should survive review. The
beneficiary list refuses to compute a cess figure, because cess is assessed on
construction cost, which this system does not hold; a number invented there is
one a board is right to distrust. And the claim document states in its own body
that it establishes employment and attendance and **not** what happened on the
day. It is hashed and audit-logged, because producing it is a read of somebody's
entire working history.

The remaining partials — R30, R33 and R35 — are:

- **R30**, grievances: built end to end, but the paper says *by voice*. The
  schema and API accept a recording with no words at all; nothing records one
  yet. That is R28.
- **R33**, iOS: builds at 17.4 MB. Signing and TestFlight need an Apple
  Developer account.
- **R35**, hosting: TLS and a live demo, currently in Europe rather than India.

---

## 4 · Platform decision: Flutter

The paper says "mobile applications", plural, for all stakeholders. That
commits to iOS, which does not exist today.

**Decision: build the multi-role application in Flutter; keep the Kotlin app
until Flutter reaches parity, then retire it.**

Reasoning, including the case against:

- **For.** One codebase for four role surfaces across two platforms. iOS is
  irrelevant for a supervisor on a ₹7,000 handset but not for an employer, an
  official or a minister opening it in a meeting — and this proposal will be
  opened in meetings.
- **Against.** The Kotlin app works, carries 34 tests, and its offline queue
  took real effort to get right. Rewriting risks reintroducing bugs that were
  already found and fixed once.
- **How the risk is managed.** The Kotlin queue is the reference
  implementation, ported behaviour by behaviour, and its test cases are
  translated first — before the code they test. The queue is where the
  difficulty lives; the screens are not the hard part.
- **What does not move.** The API is unchanged. Flutter is a client, and the
  server keeps every guarantee it already enforces.

---

## 5 · Build order

Sequenced so that each step produces something demonstrable, and so the
partials — which a demo can conceal — are closed before new surfaces are added.

| Step | What | Why here |
|---|---|---|
| 1 | ~~Flutter scaffold: session, API client, offline queue, role routing~~ **done** | The spine. Everything else hangs off it. |
| 2 | ~~Supervisor: roster and attendance marking, offline~~ **done** | The highest-traffic surface, and the one with the hardest logic |
| 3 | ~~Worker: wages, and attendance confirmation (R10)~~ **done** | Closed the most misleading partial |
| 4 | ~~Contractor and employer: sites, gangs, compliance standing~~ **done** | Completed the field roles |
| 5 | ~~Language: six languages across the interface (R27)~~ **done** | Only auth messages had been translated |
| 6 | iOS build ✓; **signing and TestFlight blocked on an Apple Developer account** | Delivers the plural in "applications" |
| 7 | ~~Grievance capture (R30)~~ **done**; voice integration (R28, R29) next | The largest remaining claim in the paper |
| 8 | ~~Welfare board and claim surfaces (R24, R25)~~ **done** (API; no console screen yet) | Turned the record into the entitlement the paper promises |

Public anchoring (R17) and verifiable credentials (R31) are stated in the paper
as *proposed*, not built, and stay that way until a pilot is authorised.

---

## 5b · Known ceiling: ledger write throughput

Measured on 30 August 2026, and it contradicts what the concept paper and an
earlier draft of the handbook claimed.

The hash chain is a total order, so every ledger insert takes one global
advisory lock. Throughput peaks at **two** concurrent writers (~590 marks a
second on a development machine) and *falls* beyond that — eight writers are
five times slower than one. Adding hardware does not help.

Batching the bulk-sync transaction improved single-writer latency sixteenfold
(1,299 ms to 82 ms per gang) and did not move the ceiling. A corridor pilot
sits comfortably inside it; a national rollout does not.

`docs/adr/0008-ledger-chain-write-throughput.md` sets out the options and
recommends periodic checkpoint chaining. It is **open**: it changes a property
the paper states in terms, so it is a decision rather than a patch.

---

## 6 · What must not regress

These are load-bearing for the paper's credibility. A change that breaks any
of them makes the submission untrue.

- A wage below the notified floor cannot be recorded.
- Every string reaches every language. A missing translation does not fail —
  it renders English at someone who cannot read it, and reports nothing.
- A worker's own answer about his own day is preserved as given — an
  unanswered day stays null, and a disputed day stays disputed. Collapsing
  either into the other destroys the only counter-record the worker has.
- A ledger entry cannot be altered or deleted.
- A mark taken offline is never lost.
- Face recognition is never the attendance gate.
- No Aadhaar number is stored. The welfare beneficiary list therefore has none
  to disclose, and carries at most the masked last four digits.
- A produced document never claims more than the record supports — not a cess
  figure this system cannot know, and not a finding about an accident.
- The platform never holds a worker's money.
- One organisation can never see another's data.
- A contractor does not read a worker's grievance about him until the principal
  employer directs it to him. A complaints box the accused reads first is a
  list of people to punish.
