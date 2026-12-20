# Government demo — delivery plan

Branch `demo`. Target: a working prototype shown to a government office in
2–3 weeks, on a hosted URL they can browse themselves.

---

## What is being demonstrated

One role-based mobile app for the four field roles, a web console for
compliance and technical administration, and a real backend behind both —
running on a URL the office can open on their own machines.

| Role | Surface | Backend today | Work needed |
|---|---|---|---|
| Supervisor | Mobile | ✅ complete | Role routing only |
| Worker | Mobile | ⚠ partial — `workers/:id`, `ledger/workers/:id/balance` exist but are not self-scoped | Self-scoped endpoints + 3 screens |
| Contractor | Mobile | ⚠ partial — `contractor-scores` exists | Sites/gangs list + 2 screens |
| Inspector | Mobile | ✅ `inspection-links`, `inspect` both exist | UI only |
| IT administrator | Web console | ❌ **no user or role management exists at all** | New endpoints + console |

The single largest backend gap is user administration. Nothing in the system
currently creates an `app_user` or assigns a role — every user to date has been
inserted by a seed script. An IT admin console is not a view over existing
endpoints; the endpoints have to be written.

---

## Sequence

Ordered by risk, not by what is pleasant to build. The hosted URL is the
least-proven part of the whole system and goes first.

### Week 1 — prove the risky path, with the app as it is

1. **Hosting spine end to end.** CI builds both images, pushes to a registry,
   deploys to a real host, migrations run as a pre-deploy job, TLS terminates.
   The container images have never been built anywhere — not in CI, not
   locally, because Docker is not installed on this machine. Until a deploy
   succeeds once, every estimate after it is a guess.
2. **Demo dataset.** One principal employer, a two-level contractor chain, two
   sites with real geofences, ~60 workers, six weeks of attendance with a
   plausible spread of anomalies, wages posted to the ledger, registers
   generated. Everything the demo shows comes from here.
3. **Real minimum wage rates** loaded with citations.

### Week 2 — the roles

4. Role-based login and navigation in one app; the four field roles.
5. Worker self-scoped endpoints and screens: my attendance, my wages, my
   consent.
6. Contractor screens: my sites, my gangs, my compliance score.
7. Inspector screens over the existing `inspect` path.
8. User and role management endpoints, plus the admin console.

### Week 3 — make it survivable

9. Rehearsal against the hosted URL, on their kind of network.
10. Failure drills: what the demo does when the network drops mid-attendance.
11. Freeze. No changes in the final three days.

---

## What I need from you

Two dependencies I cannot resolve myself, both worth starting now.

**A host, and its credentials.** I cannot create cloud accounts or enter payment
details — that is yours to do. Once an account exists I will do the rest:
provisioning, deploy scripts, TLS, the lot. Two constraints:

- **India region.** DPDP data-localisation, and the first question a government
  office may ask about where the data sits.
- **Not the Helsinki box.** That is the passive standby for your trading bots.
  Worker data does not belong on it and neither does the resource contention.

**The wage notifications.** You chose to verify real rates, which is the right
call — a labour ministry audience will recognise wrong Delhi or Haryana figures
on sight, and the wage-floor block is the most compelling thing in the demo
precisely because it is enforced against a real number. I need the current
notifications for Delhi (construction, four skill grades) and Haryana
(construction and warehousing, zone A). I can research candidates and cite
sources, but the figures must be confirmed by someone who can be accountable
for them. I will not guess them into the database.

---

## Deliberate limits

Stated now so they do not surface as surprises during the demo.

- **Synthetic data only.** No real worker's information goes into a demo
  system. Names, mobiles and IDs are visibly fictional.
- **No real money moves.** The platform never holds funds by design, and the
  payments path is blocked on counsel regardless.
- **OTP delivery.** DLT registration will not be complete in three weeks. The
  demo will use a controlled login path rather than live carrier SMS, and this
  should be stated to the audience rather than hidden — the honest framing is
  that carrier registration is in progress, which is true.
- **Not a pilot.** A demo proves the system does what is claimed. It does not
  establish that a supervisor will use it at 7am, which remains the open
  question and is worth saying out loud.

---

## What I would cut first if time runs short

In this order, and each cut leaves a coherent demo:

1. Contractor screens — the compliance score already appears in the web
   console, so the story survives without a mobile view of it.
2. Inspector mobile UI — the inspection link can be opened in a browser
   instead, which is arguably the more realistic flow anyway.
3. Worker wage-history screen — keep attendance and consent, which carry the
   "the worker is not merely a data subject" point on their own.

The supervisor flow, the admin console and the hosted URL are not cuttable.
They are the demo.
