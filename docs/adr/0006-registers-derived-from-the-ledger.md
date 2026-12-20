# ADR 0006 — Statutory registers are derived from the ledger, never composed

**Status:** Accepted · 2026-08

## Context

Under the OSH Code and the Code on Wages a principal employer must keep muster
rolls, wage registers, deduction and overtime registers contemporaneously. In
practice they are reconstructed from memory and a paper attendance book in the
days before an inspection, by a clerk who was not present for most of the
period.

That is the pain this product sells against, so the registers cannot be built
the same way.

## Decision

Every register is a projection of the wage ledger and the attendance record. No
register has its own stored numbers, its own computation of wages, or any
writable state.

A generated register is recorded immutably with:

- the statutory provisions and state rule it answers to
- a SHA-256 hash of the canonical data (not the rendering)
- the row count and generation timestamp

Regeneration appends a new record. Nothing is ever overwritten.

## Consequences

**A register cannot disagree with what the worker was paid.** The wage register
reports the same ledger entries that determined the payout. There is no second
computation to drift.

**The same facts always hash the same.** JSON, CSV and HTML renderings of one
generation share a hash, so a copy produced months later can be checked against
the record of what was shown on the day. The hash covers the data, deliberately,
not the presentation.

**Registers surface non-compliance rather than hiding it.** The wage register
computes the effective daily rate after deductions and compares it to the
notified minimum, flagging any worker who falls below. That is precisely what an
inspection looks for, so the employer should see it first — burying it would
make the product complicit.

**Warnings travel with the document.** Flagged attendance, missing inductions
and inter-State migrant counts appear in the header. A register that quietly
omitted flagged entries would be a nicer document and a worse one.

## Rendering

JSON, CSV and HTML. No PDF dependency: CSV is what a site clerk actually opens,
and browser print from the HTML view covers the inspector. Revisit if a state
mandates a specific PDF form.

## What is NOT yet handled

- **Register formats are not state-specific.** The columns are common across
  states; several states prescribe their own forms. Per-state templates are
  needed before a real filing.
- **Statutory citations name the Code and rule set, not a notification number.**
  Marked `VERIFY NOTIFICATION` in `statutory-basis.ts`, the same discipline as
  the minimum-wage seed data.
