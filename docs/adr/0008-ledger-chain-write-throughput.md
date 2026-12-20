# ADR 0008 — The hash chain caps ledger write throughput

**Status:** open. Needs a decision before any pilot that carries real payroll.
**Date:** 2026-08-30

---

## Context

The concept paper and the technical handbook both claim that national scale is
undramatic: about four crore attendance marks a day, batched by gang, works out
at roughly ninety requests a second, and "a single well-specified PostgreSQL
instance serves this without difficulty."

That was arithmetic. It had never been measured. `scripts/loadtest.sh` now
measures it, and the arithmetic was wrong about the thing that matters.

## What was measured

A development laptop running the API, the database and the load generator
together — so the absolute numbers are pessimistic. The shape is not.

| Concurrent writers | Marks / second | Latency p50 |
|---|---|---|
| 1 | 158 | 82 ms |
| 2 | **590** | 85 ms |
| 4 | 198 | 244 ms |
| 8 | 31 | 6,980 ms |

Throughput peaks at two concurrent writers and then **falls**. Eight writers
are five times slower than one. This is a lock convoy, and it is not a tuning
problem.

## Why

Every ledger insert takes a single global advisory lock:

```sql
PERFORM pg_advisory_xact_lock(hashtext('ledger_chain'));
```

It has to. A hash chain is a total order: entry N's hash covers entry N-1's
hash, so the tip of the chain is a single point of contention by construction.
There is exactly one such lock in the system and every wage accrual, on every
site, in every state, queues behind it.

**Adding hardware does not help.** The critical section is serial, so the
ceiling is set by how fast one transaction can hold and release that lock.

## What has already been fixed

`bulkSync` opened one transaction per mark, inside the loop. A forty-five mark
batch therefore acquired and released the global lock forty-five times, with a
round trip each way. It now runs the whole batch in one transaction with a
savepoint per item, which preserves per-item outcomes and partial-failure
isolation.

That is a **16× improvement** in single-writer latency — 1,299 ms to 82 ms per
batch — and it is worth having regardless of what is decided below. It moves
the constant. It does not remove the ceiling.

## The options

### A. Accept it, and pilot within the ceiling

A corridor pilot is tens of thousands of workers, not five crore. At 590
marks/second the pilot is nowhere near the limit and this can wait. The risk is
discovering the wall during a rollout rather than before one.

### B. Chain per batch rather than per entry

One chain link per posted group instead of per row. Tamper evidence survives at
group granularity — no group can be altered or removed undetected. Cuts lock
acquisitions by the number of entries per group.

Still a global lock, so it moves the ceiling without removing it.

### C. Periodic checkpoint chaining — **recommended**

Ledger rows are written with no chain and no lock. A background job computes a
Merkle root over everything since the last checkpoint, on an interval, and
writes one chained checkpoint row.

Writes become fully parallel; the lock leaves the write path entirely.

The cost, stated plainly: tamper evidence becomes "these rows existed and were
unaltered as of the last checkpoint" rather than "as of the instant they were
written". An attacker with database write access could alter a row inside the
current unchecked window. That window is the checkpoint interval — a minute is
cheap.

This is how notarisation and transparency logs actually work, and it composes
with the public anchoring already proposed as R17: the checkpoint root is
exactly what you would publish.

### D. Partition the chain by site or state

One chain per site. Removes global contention, keeps per-row chaining. Loses a
single global order, so "no entry anywhere was removed" becomes "no entry on
this site was removed" — which is arguably the question anyone actually asks.

## Why this needs a decision rather than a commit

Options C and D change a property the concept paper states in terms:
*hash-chain every entry*. That is a claim made to a government reader about how
the record resists tampering. Weakening it — even to something defensible and
standard — is not a change to make quietly inside a performance fix.

## Recommendation

Take **C**, with a one-minute checkpoint interval, before any deployment that
carries a real payroll. Until then the batching fix is enough for a pilot, and
the handbook and the concept paper should stop claiming a throughput figure
that has now been measured and found wrong.
