# ADR 0003 — Global hash chain over the ledger

**Status:** Accepted · 2026-07

## Context

The ledger must be tamper-evident: if someone with database access alters a
historical entry, that must be detectable after the fact.

## Decision

Each entry stores `prev_hash` and
`entry_hash = sha256(prev_hash || canonical_payload)`, forming a single global
chain. `verify_ledger_chain()` walks it and reports breaks. Chain extension is
serialised with a transaction-scoped advisory lock.

## Why not blockchain

An append-only hash-chained table in PostgreSQL provides every property that
matters here — immutability, tamper evidence, verifiable history — at roughly
one percent of the operational complexity. There is no adversarial multi-party
consensus problem to solve: the parties who need to trust the record (worker,
employer, labour department, insurer, court) are satisfied by a verifiable
chain plus ordinary backups and access control.

## Known limit — write serialisation

A single global chain serialises inserts. At the Year 7 projection
(~15 lakh entries/day ≈ 17/sec average) this is comfortable, but payday bursts
concentrate writes.

**If contention appears**, shard the chain by `employer_id`: one chain per
employer, each independently verifiable, with a daily roll-up entry that hashes
every shard head into a global chain. This preserves tamper evidence while
allowing parallel writes. Do not do this pre-emptively — measure first.

## Verified

The invariant suite proves the chain detects tampering performed by an actor
who first disables the protective rules, which is precisely the privileged
attacker this control exists for.
