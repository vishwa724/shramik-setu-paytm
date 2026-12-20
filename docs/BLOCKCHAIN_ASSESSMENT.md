# Would blockchain improve this?

Short answer: **partly, and not in the way the word is usually meant.** Two
specific mechanisms are worth adopting. A full distributed ledger is not.

This document exists so the claim made in the submission deck is defensible if
a technical adviser in a ministry interrogates it — which, on a proposal of
this kind, they will.

---

## What the system already does

The wage ledger is append-only and hash-chained today. Every entry carries the
SHA-256 hash of the entry before it, so altering any historical record breaks
every hash after it, and a scheduled check detects the break. `UPDATE` and
`DELETE` are refused by the database itself, not by application code.

That is the property people usually *mean* when they say "blockchain" — a
record that cannot be quietly rewritten. It is already here, without a
distributed consensus protocol, and it costs nothing per transaction.

So the real question is narrower and more useful:

> What does a distributed ledger add that a hash chain in one database does
> not?

Exactly one thing: **it removes the need to trust the operator.**

---

## Where that actually matters

A hash chain proves the record has not changed *since it was written*. It does
not prove the operator did not rewrite the entire chain — recomputing every
hash from a chosen point — because whoever controls the database controls the
hashes too.

For most systems that is an acceptable risk. Here it is not entirely, and for
a reason specific to this proposal: the value of the record rests on it being
credible to parties who have an interest in disputing it. A contractor facing
recovery, an insurer facing a claim, a worker's family in a compensation
proceeding, and — over a long enough horizon — a future government reviewing
the actions of a previous one.

Two mechanisms address this. Both are cheap.

### 1. Public anchoring of the chain root — recommended

Once a day, publish a single hash — the current root of the wage-ledger chain
— to a public, permissionless blockchain. One transaction. A few rupees.

This is *timestamping*, not storage. **No worker data leaves the system**; the
published value is a 32-byte hash that reveals nothing and cannot be reversed.
What it establishes is that the ledger as it stood at that moment is fixed in
a place the operator does not control.

Anyone can then verify, years later, that a wage record existed on the date it
claims to — including a party who does not trust the government of the day.
For a system whose entire proposition is evidence, that is a meaningful
upgrade in credibility for a negligible cost.

Public anchoring is the mechanism used by several national land-registry and
academic-credential systems, and it is well understood by auditors.

### 2. Verifiable credentials for portability — recommended

A worker's employment history is currently only as portable as the central
system's availability. Issuing his work record as a **cryptographically signed
credential he holds** — the W3C Verifiable Credentials model — lets a new
employer, a welfare board in another state or an insurer verify it
independently, offline, without an API call.

This matters because the population is defined by movement. A worker who
leaves Chhapra for Gurugram and then Bengaluru should not need three systems
to agree with each other to prove he worked.

Note that this is *cryptography*, not a blockchain. It is frequently marketed
as one.

### 3. A permissioned distributed ledger — NOT recommended

The usual proposal: run nodes at the Labour Ministry, state welfare boards,
insurers, and large employers, with consensus across them.

Arguments against, in order of weight:

- **It solves a trust problem that does not exist here.** In a government
  scheme the state is the trusted authority by construction. Distributing the
  ledger to parties who are already bound by statute adds ceremony, not trust.
- **It makes the hard part harder.** A supervisor at a site gate on a
  intermittent 2G connection needs writes to settle in milliseconds. Consensus
  across institutional nodes is orders of magnitude slower and introduces
  failure modes at exactly the moment attendance is being marked.
- **Governance becomes the bottleneck.** Every schema change requires
  agreement among node operators. Minimum wage schedules revise twice yearly.
- **It is a permanent operating cost** — nodes, key custody, upgrade
  coordination — carried by welfare budgets.
- **Personal data on a distributed ledger conflicts with DPDP.** The right to
  erasure and an immutable replicated record are in direct tension. Anchoring
  hashes avoids this entirely; replicating records does not.

---

## What blockchain cannot fix, and should never be claimed to

This is the point most likely to be tested in a technical review, and the
proposal is stronger for stating it first.

**A tamper-proof record of a false entry is a permanent false entry.**

If a supervisor marks forty-eight workers present when thirty were there, the
chain records that faithfully, hashes it, anchors it publicly, and defends it
forever. No cryptography detects it.

What detects it is the ordinary, unglamorous machinery already built:
geofence and timing anomalies, the worker's own confirmation of his
attendance, capture-rate patterns that differ from a contractor's peers, and
a human reviewing a queue. The integrity of the *input* is an operational
problem, and it is where the real risk lives.

Any vendor proposing blockchain as an answer to labour-record fraud should be
asked how it addresses this. It does not.

---

## Where AI genuinely helps

Applied narrowly, and each with a real caveat.

| Application | Value | The caveat |
|---|---|---|
| **Ranking the review queue** | The compliance manager sees hundreds of flags. Learning which patterns actually turned out to be fraud puts the right ones first. | Must rank, never decide. A model that auto-rejects attendance decides a worker's wage without a human. |
| **Ghost-worker detection** | Cross-site duplicate presence, impossible travel, and attendance patterns that do not match a real gang are detectable statistically. | Every hit is a hypothesis for a human to check, not a finding. |
| **Voice interaction in low-literacy languages** | The strongest case. Speech recognition and synthesis in Bhojpuri, Maithili and Odia let a worker query his own wages by phone call. For a worker who cannot read, this is the difference between having a record and being able to use one. | Accuracy in these languages is materially worse than in Hindi or English. Needs measurement, not assumption. |
| **Wage-computation anomaly checks** | Detecting deductions that deviate from a site's norm. | Rules already catch most of this; ML adds value only at scale. |

**Where AI should not be used:** face recognition as the *sole* basis for
attendance. It fails more often on darker skin, on dusty faces, in poor light
and on worn devices — every condition of a construction site. A worker wrongly
refused loses a day's wage. It may support attendance; it must never be the
gate.

---

## Recommendation

| Mechanism | Verdict |
|---|---|
| Hash-chained append-only ledger | **Built.** The core integrity property, already delivered. |
| Daily public anchoring of the chain root | **Adopt.** High credibility value, negligible cost, no personal data published. |
| Verifiable credentials for worker portability | **Adopt in Phase 2.** Directly serves the migrant use case. |
| Permissioned distributed ledger | **Reject.** Cost and latency for trust the state already has. |
| AI for review prioritisation and voice access | **Adopt, narrowly.** Assistive only, human decides. |
| Face recognition as the attendance gate | **Reject.** Exclusion risk falls on the worker. |

The honest framing for the submission: the system already provides the
tamper-evidence blockchain is usually invoked for, and proposes to anchor that
evidence publicly so it does not rest on trusting any single operator —
including the government itself.
