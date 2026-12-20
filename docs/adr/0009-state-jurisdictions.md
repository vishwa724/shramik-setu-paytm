# ADR 0009 — Source and destination states as first-class readers

**Status:** accepted, implemented in migration 014.
**Date:** 2026-09-09

---

## Context

The system was built for employers. Every role — supervisor, contractor,
principal employer, compliance manager — is scoped through
`organisation_subtree()`, the contracting chain. That is the right model for
the people who run a site.

It leaves out the party that actually holds the statutory levers.

Labour sits on the **Concurrent List** (List III, Entries 22–24). The four
Labour Codes are central, but the rules that bind are notified by states,
minimum wages are fixed by states, contractors are licensed by states, sites
are inspected by state officers, and the welfare cess is collected and
disbursed by **state** boards. A state does not need to wait for anyone to act
on any of this.

And a migrant worker has **two** states with a legitimate interest, not one:

- **Maharashtra** has the site. Its officers license the contractor, inspect
  the workplace, and collect the cess.
- **Bihar** has the citizen. Its welfare schemes cover him, its officials are
  who his family goes to when he stops sending money home, and it has no way
  whatsoever of knowing where he is.

Today neither can see anything. `worker.home_state` and `site.state` are both
recorded and indexed, so the data is present. There is simply no role that
reads by geography.

## Decision

Add a **jurisdiction** scope, orthogonal to the organisation scope, with two
roles — and make them deliberately asymmetric.

### `STATE_LABOUR_DESTINATION` — sees work on sites in its state

Individual records by default. This is the state's own territory and its
existing statutory remit: it already licenses the contractor and inspects the
site. Nothing here is new authority, only a faster way to exercise what it has.

Filter: `site.state = <jurisdiction>`.

### `STATE_LABOUR_SOURCE` — sees its own citizens, wherever they are

**Aggregate by default. Individual records only against a recorded lawful
basis.**

Filter: `worker.home_state = <jurisdiction>`.

## Why the asymmetry

This is the load-bearing decision and it is a privacy decision before it is a
technical one.

A Bihar official reading the wage record of a named worker in Mumbai is
reading personal data generated in another state's territory, about an
employment relationship Bihar is not party to. Done casually and at scale,
that is surveillance of the state's own citizens by virtue of their being
poor and mobile.

Done on a trigger — a family reporting no contact, a death or accident claim,
a grievance, the worker's own request — it is exactly the protection those
citizens are currently denied, and the reason a source state should want this
at all.

So the source jurisdiction gets:

- **Aggregate freely.** How many of my citizens are working, in which states
  and districts, in what trades, being paid what in total. Enough to plan a
  welfare scheme, size a helpline, or answer an assembly question. No
  individual is identifiable.
- **Individual on the record.** A lookup names the worker, states the basis
  from a fixed list, and is audit-logged with the officer's identity. The
  record returned is the same claim-evidence pack a welfare board gets.

A source state that wants a list of every citizen working in Maharashtra
cannot have one. A source state that wants to answer a widow in Madhubani can,
in under a minute, and the fact that it asked is permanently recorded.

## Consent

Sharing a work record with the worker's home state is a distinct purpose and
gets a distinct consent: `HOME_STATE`. It is not bundled with `EMPLOYMENT`, it
can be declined without affecting anything else, and a declined worker is
absent from individual lookups while still counted in aggregates.

The system already refuses bundled consent; this follows the same rule rather
than making an exception for a government reader.

## What this does not do

- It grants no enforcement power. A state officer sees a record; acting on it
  runs through whatever process that state already has.
- It does not make one state's officers visible to another's.
- It does not let a jurisdiction write. Every jurisdiction endpoint is a read.

## Consequences

- Two new roles, a `jurisdiction` column on `app_user`, and a
  `jurisdiction_lookup` table that exists to be audited.
- `ScopeService` gains a second axis. Every existing organisation-scoped query
  is untouched.
- A state can be given a login on the demonstration environment and shown its
  own corridor without any other state's data being reachable — which is what
  makes a state-level pitch demonstrable rather than hypothetical.
