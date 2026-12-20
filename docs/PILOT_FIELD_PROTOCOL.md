# Pilot field protocol

How to find out whether this works, before building more of it.

---

## The problem this document exists to fix

There are now roughly 200 automated checks across four surfaces, a
tamper-evident ledger, an offline queue that survives twelve failed syncs, and
OTP delivery in six languages including two that are almost never offered to
this workforce.

**Zero hours have been spent watching a real supervisor mark a real gang.**

Every design decision in this repository rests on assumptions about a person
nobody on this project has met. The tests prove the code does what it was told.
They cannot tell you whether it was told the right thing. That question is
answered on a site at 7am or it is not answered at all.

---

## The four assumptions that carry the whole product

These are load-bearing. If any is wrong, a large part of what has been built is
wrong with it. They are listed with what would falsify each — because the point
of a pilot is to find out, not to be reassured.

### 1. The supervisor will mark attendance at all

**Assumed:** a supervisor marks a 48-worker gang in about three minutes on a
phone, and prefers it to a paper muster.

**Why it might not hold:** for many contractors *opacity is the margin*. The
supervisor works for the contractor. A tool that makes attendance verifiable
takes away something valuable to the person who controls his employment. He
does not need to refuse — he need only be slow, and inconsistent, and the data
becomes worthless.

**Falsified if:** capture rate sits below ~70% after two weeks, or marks cluster
in a single burst at the end of the day rather than at the gate. The second is
worse than the first, because it looks like success.

**What to do about it:** this is why the product is sold over the contractor's
head to the principal employer who carries statutory liability. Check whether
that pressure actually reaches the supervisor, or dissipates before it does.

### 2. Voice OTP reaches people SMS cannot

**Assumed:** for Bhojpuri and Maithili speakers, a spoken code succeeds where a
written one fails, so voice is the first channel rather than a fallback.

**Falsified if:** voice success rates track SMS, or workers hang up on an
unknown number before the code is spoken. The script leads with who is calling
for exactly this reason — check whether that survives contact with a real
handset on speakerphone in site noise.

**Measure:** `otp_delivery_health`, split by channel and language.

### 3. Anomaly flags are worth a human's time

**Assumed:** a compliance manager works a queue of geofence and timing flags,
and the queue is small enough to work and large enough to matter.

**Falsified if:** day one produces hundreds of flags. A queue nobody can clear
is abandoned within a week, and then the platform is claiming to detect ghost
workers while detecting nothing. Equally falsified if it produces none — a
detector that never fires is not evidence of honesty.

**Watch for:** legitimate reasons a worker is 4 km from site that nobody
anticipated. Material transport, a second site, a gate moved since the polygon
was drawn. Each one found in week one is a false-positive class removed before
it trains the manager to dismiss the queue.

### 4. The register is what the principal employer actually wants

**Assumed:** an instantly-produced statutory register is worth paying for.

**Falsified if:** the compliance manager exports it once and goes back to the
contractor's spreadsheet, or if an inspector rejects the format. **Get one real
register in front of one real inspector before building more of them.**

---

## Before the first site visit

Run the executable gate:

```bash
./scripts/preflight.sh
```

Then the four things a script cannot check, from
[DEPLOYMENT.md](DEPLOYMENT.md): counsel's opinion on co-employment, the
payments structure, the DPDP consent notice reviewed in every language offered,
and — for a pilot specifically — the principal employer's written agreement
that this data will not be used to penalise individual workers.

That last one matters more than it looks. The first time a worker is docked pay
because of something this system recorded, adoption ends, and the story travels
faster than any amount of product work.

---

## Day one

**One site. One gang. One supervisor.** Not a phased rollout — a single
morning, watched.

Arrive before the supervisor does. Watch the marking happen without helping.
Every instinct will be to help; helping destroys the only data the day
produces.

### What to record by hand

Paper, not the app. You are measuring the app, not testing it.

| Observation | Why it matters |
|---|---|
| Time from opening the app to the last worker marked | The three-minute assumption, measured |
| Every pause longer than five seconds, and what caused it | Where the design is wrong |
| Every time the supervisor asked a question | Each one is a UI failure |
| How many workers he skipped, and why | Absent, unknown, or the app made it hard |
| Whether he was standing, walking, or sitting | The UI assumes one of these |
| Signal strength, and whether the queue drained | The offline path's first real test |
| Whether anyone looked over his shoulder | Attendance is contested; who contests it |
| What he did *instead* at any point | The paper muster's real replacement cost |

### Questions worth asking, after

Ask at the end of the day, not during.

- What would make you stop using this tomorrow?
- Who else asked you what you were doing?
- If a worker says he was present and the app says he was not, what happens?
- What did you have to do twice?

That third question is the one to listen hardest to. The whole system assumes
the ledger settles disputes. Find out who actually settles them today.

### What to check in the data that evening

```bash
psql "$DATABASE_URL" -c "SELECT * FROM otp_delivery_health;"
```

- Capture rate against gang size — did anyone get missed?
- Flags raised, and whether any were nonsense
- Marks recorded offline vs online, and how long the queue took to drain
- Whether the ledger balances (it should; if it does not, stop)

---

## Weeks one to four

Add nothing. Resist every request for a feature until week four.

| Week | Focus | The question |
|---|---|---|
| 1 | One gang, watched daily | Does the supervisor keep doing it unwatched? |
| 2 | Same site, all gangs | Does it hold when nobody is standing there? |
| 3 | Add the compliance manager | Is the flag queue workable? |
| 4 | One register to one inspector | Is the output accepted? |

**The metric that matters is week-two capture rate without an observer
present.** Everything else is downstream of whether marking happens when nobody
is watching.

---

## What would justify stopping

Written down now, while it is cheap to be honest:

- Capture rate below 50% in week two, with no fixable cause found
- The supervisor marking the whole gang present every day regardless — the
  system then launders fiction into a signed register, which is worse than
  paper
- An inspector rejecting the register format outright
- The principal employer unwilling to act on a low contractor score — the
  scorecard is the commercial thesis; if nobody acts on it, there is no product
- Any use of the data to penalise a worker

The fifth ends the pilot the same day, regardless of the other four.

---

## What NOT to build until this is done

Every one of these is defensible in the abstract and premature today:

- Payments and escrow — blocked on counsel regardless
- Insurance, skilling, credit — all downstream of attendance being trusted
- More languages — six are unvalidated
- Biometric or face-based attendance — solves a fraud problem not yet observed
- Terraform, telemetry, staging — real gaps, but they serve scale, and scale is
  not the current risk
- A worker-facing app — the worker is never charged and barely onboarded yet;
  find out what he actually wants before assuming it is an app

The current risk is not that this fails to scale. It is that it scales
something nobody uses.
