# Demo script

Twenty minutes, five roles, one argument. Written to be read on the way there.

---

## The argument, in one breath

India already knows how many migrant workers there are. What it cannot see is
whether a particular worker, on a particular site, on a particular day, was
present and was paid the lawful wage. That gap is where the exploitation
lives, and it is a **records** problem before it is a welfare problem.

This system closes it by making the record impossible to falsify after the
fact, and by making the statutory registers a **by-product** of that record
rather than a document somebody types up before an inspection.

---

## Before you walk in

- [ ] Open the URL on your own phone and laptop. Confirm the padlock.
- [ ] Run `./scripts/demo-smoke.sh` — 14 checks, takes seconds.
- [ ] Run `./scripts/demo.sh unlock` if you rehearsed logins recently.
      **Three login codes per number per fifteen minutes**; a fourth attempt
      in the room fails and looks like a broken product.
- [ ] Have the offline story ready — you will be asked about connectivity.
- [ ] Know the two things you will be asked that you cannot answer yet
      (below). Say so plainly; it lands far better than improvising.

---

## The sequence

Do it in this order. It builds an argument rather than touring features.

### 1 · The supervisor, at the gate — 4 min

Sign in as **9000000001** (Ramesh Kumar, supervisor).

Say: *this is a man standing at a site gate at seven in the morning with 48
people in front of him.*

Show the roster downloading in **one request**, and mark a few workers. Then
the point that matters: **turn off wifi and keep marking.** The queue holds,
and syncs when signal returns.

> Why it matters: the alternative is a paper muster that gets written up at
> the end of the week from memory. Everything downstream depends on capture
> happening *at the gate*, so the app is built for a phone with no signal.

### 2 · The worker sees his own wages — 3 min

Sign in as **9000000010** (Shyam Ram, worker).

Show earned, deductions, and what is still owed.

> Why it matters: the worker is not merely a data subject here. He sees the
> same number the inspector sees, from the same ledger, because there is only
> one number. **Note what is absent — there is no wallet.** The platform never
> holds funds; it records what is owed and by whom.

### 3 · The compliance manager finds the problem — 5 min

Sign in as **9000000203** (Arun Bhatia, compliance manager).

**Flagged queue.** These marks were not flagged by a human, and were not
seeded — the database computed them from the geofence and the timing. Open one
that is 3 km off site and read the explanation: *often legitimate, a worker
sent elsewhere, but worth asking.*

> Why it matters: the product does not accuse anybody. It surfaces what
> deserves a second look and leaves the judgement to a person.

**Contractor scorecard.** Ranked worst-first. Every input is evidence a
contractor cannot self-report: capture rate, wage breaches the database
refused, unreviewed flags, missing inductions.

> Why it matters: this is the commercial engine. The principal employer carries
> statutory liability for workers it does not employ. This turns "am I
> exposed?" into "which contractor is the problem?"

### 4 · The register generates itself — 3 min

Still as the compliance manager: generate a **Muster Roll**.

Say: *nobody typed this. It is derived from the ledger at the moment you asked
for it, and it carries a verification hash.*

> Why it matters: a register that is typed up is a register that can be typed
> up differently. This one cannot.

### 5 · The inspector needs no account — 3 min

Create an inspection link, then **open it on a different device** — ideally
hand your phone to someone in the room.

No login. No app. It shows the site, what the link covers, and the registers.
It expires, it is limited to one site, and every access is recorded.

> Why it matters: this is the piece that makes the system useful to the state
> rather than merely to the employer.

### 6 · The thing that cannot be undone — 2 min

Close on the ledger.

Wage entries are append-only, enforced by the database itself — not by
application code that a rushed change could bypass. Each entry is hashed onto
the previous one, so altering a past wage breaks the chain and a nightly check
catches it.

Then say the sentence the room is waiting for:

> *A wage below the notified statutory minimum is refused by the database. Not
> warned about. Refused. The record cannot be created.*

---

## Questions you will be asked

**"Is this real data?"**
No. Every worker, contractor and number is invented. Say it early and
unprompted — a government audience assumes real PII until told otherwise.

**"Where is the data hosted?"**
This demo runs in Europe. Production will be in an India region — the
architecture requires it for DPDP data-localisation.

**"How does a worker who cannot read use this?"**
Six languages, including Bhojpuri and Maithili. For those two, voice is the
*first* channel, not a fallback, because a large share of that workforce
cannot read an SMS in any script.

**"What stops a supervisor marking everyone present?"**
Honestly: nothing, alone. Geofence and timing anomalies surface it, the worker
can confirm his own attendance, and the contractor's capture pattern shows up
in the scorecard. But this is a real limit and worth saying so — the system
makes falsification *visible and expensive*, not impossible.

**"What about Aadhaar?"**
The number is never stored. Only a verification token and the last four
digits. This is worth volunteering.

**"Can we see it work with a real contractor?"**
Not yet, and this is the honest answer: no supervisor has used this on a real
site. That is the next step, not a finished claim.

---

## Two things to say before you are asked

Both are stronger volunteered than extracted.

**SMS is not live yet.** Login codes appear on screen because carrier
registration under the TRAI DLT regime takes three to five weeks and is in
progress. Nothing about the system depends on that; it is a queue.

**The wage rates in this demo are illustrative.** The enforcement is real — the
database genuinely refuses a wage below the floor — but the figures behind it
have not been verified against current notifications. Do **not** let anyone
leave believing those are the notified Delhi or Haryana rates.

---

## If something breaks

**Login fails.** Almost certainly the rate limit — three codes per number per
fifteen minutes. Use a different role's number and carry on; come back to it.

**A page will not load.** Reload once. If the stack is genuinely down, say so
and move to the inspection link, which is a separate path.

**Do not debug in the room.** Move to the next section. A demo that continues
past a glitch reads as robust; a demo that stops to investigate reads as
fragile.
