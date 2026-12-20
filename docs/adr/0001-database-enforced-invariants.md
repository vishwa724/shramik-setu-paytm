# ADR 0001 — Enforce core invariants in PostgreSQL, not application code

**Status:** Accepted · 2026-07

## Context

The wage ledger is the artefact this company would be audited on and that a
court would be asked to accept as evidence of what a worker was owed. Several
rules protect it: entries must balance, must never be edited, must be
tamper-evident, and a wage must never fall below the state-notified minimum.

These could live in the service layer. Every ORM makes that the path of least
resistance.

## Decision

Enforce them in the database:

- balance asserted by a deferred constraint trigger at `COMMIT`
- `UPDATE`/`DELETE` blocked by rules **and** revoked grants
- hash chain assigned by a `BEFORE INSERT` trigger
- minimum-wage floor enforced by a `BEFORE INSERT` trigger that raises
- child-labour, Aadhaar-minimisation and consent-uniqueness as constraints

## Consequences

**Good.** The guarantees survive a rushed hotfix, a second service written in
another language, a batch import, and a direct `psql` session. "It cannot
happen" is demonstrable rather than asserted — see the invariant suite.

**Bad.** Business logic in SQL is harder to unit test in isolation, and
triggers are easy to overlook when reasoning about a write. Mitigated by
keeping the trigger set small, documented, and covered by an executable suite
that runs on every migration change.

**Accepted cost.** Two round trips are needed for some writes that could
otherwise be one. Irrelevant at the volumes involved (~17 ledger entries/sec at
the Year 7 projection).
