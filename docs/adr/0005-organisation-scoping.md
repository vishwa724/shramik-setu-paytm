# ADR 0005 — Row-level scoping follows the contractor chain

**Status:** Accepted · 2026-07

## Context

Multiple competing employers and their contractor chains share one database.
Cross-tenant leakage is not merely a privacy issue:

- Wage rates across a labour market are commercially sensitive.
- A worker's dispute history, visible to other employers, becomes a blacklist.
- Headcount and attrition reveal a competitor's project status.

## Decision

Visibility derives from `organisation.parent_id` via `organisation_subtree()`,
a recursive CTE. A principal sees their own organisation and everything beneath
it, and nothing sideways.

Enforcement is explicit at every endpoint: `assertCanAccess*` for single
resources, and a scope predicate applied inside the service for list queries.

## Why not Postgres Row Level Security

RLS was considered and rejected for now. It requires a per-request session
variable (`SET LOCAL`), which interacts awkwardly with connection pooling and
is easy to lose across a transaction boundary — a failure that silently opens
access rather than closing it.

Explicit checks are more verbose but visible in review and testable directly.
Revisit if the endpoint count grows past the point where an audit is tractable.

## Known weakness

**This depends on every new endpoint remembering to scope.** A scoping guard is
easy to omit, and omission fails OPEN.

During implementation exactly this happened three times: attendance marking,
worker confirmation and ledger reversal all shipped without a check. The
cross-tenant tests caught all three, one of which allowed writing wage entries
against another employer's worker.

Therefore:

1. Every endpoint touching worker, attendance, deployment, site or ledger data
   MUST have a cross-tenant test in `test/auth.spec.ts`. A test that only
   proves the happy path is not sufficient.
2. Resource-not-found and not-permitted return the SAME response. Otherwise the
   API becomes an oracle for probing a competitor's workforce.
3. When the endpoint count makes this unmanageable, migrate to RLS as
   defence in depth rather than as a replacement.
