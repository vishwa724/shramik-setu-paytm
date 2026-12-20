# Compliance dashboard

The web interface for Anjali — the EHS and compliance manager who carries the
exposure, pushes for the purchase, and until now had no interface at all.
Registers existed only as API responses.

```bash
npm install && npm run dev     # http://localhost:5173, proxies /v1 to :3000
npm test                       # 43 component tests
npm run build                  # ~185 KB, 59 KB gzipped
```

## Four screens, each answering a question she cannot answer today

**Sites** — *how many people are on my site right now, and are they supposed to
be?* Live headcount against deployed count, flags outstanding, and missing
inductions surfaced rather than buried, because that is the first document
anyone asks for after an accident.

**Flagged** — the anomaly review queue. This is the screen that makes the
fraud-detection claim real: a flag nobody looks at is worse than no flag,
because it lets everyone believe ghost workers are being caught while nothing
is being caught.

**Registers** — generate, download as CSV, or mint a time-limited inspector
link. Derived from the wage ledger, so a register cannot disagree with what a
worker was actually paid.

**Contractors** — the scorecard. Turns "am I exposed?" into a ranked list of
which contractor is the problem.

## Two things the review screen is careful about

**A flag is not an accusation.** Most out-of-geofence marks are a worker
legitimately sent elsewhere. The wording, the plain-language explanations and
the order of the buttons all assume innocence first — "Explained — no problem"
sits above "Escalate as suspected fraud". The opposite framing turns a review
queue into a punishment queue, and the person punished is the worker.

**Reviewing never changes a wage.** The worker was paid when the mark was
accepted. A review records a judgement about a flag; a correction is a
reversing ledger entry, made deliberately elsewhere. The screen says so, and a
test asserts it.

## What the tests pin down

43 component tests, written against behaviour rather than markup. The ones
worth knowing about:

**Framing, not just function.** The review screen is tested for its *ordering* —
"Explained — no problem" must appear before "Escalate as suspected fraud" in
the DOM. A reviewer primed toward suspicion escalates ordinary days, and the
person who suffers that is the worker. Also tested: raw flag names never reach
the screen, a worker's own dispute is given prominence, and the screen states
that reviewing does not change a wage.

**Refresh serialisation.** Five concurrent requests with a near-expired token
must trigger exactly one refresh. Firing five would rotate the first result
away and trip the server's reuse detection, revoking the token family and
signing the user out — the same hazard the Android side has, tested on both.

**Empty is not broken.** Every list distinguishes "nothing here" from "the
request failed", and a server error is surfaced rather than rendering an
innocent-looking empty state. Telling a compliance manager her site is clean
when the request 403'd is the worst possible failure on this screen.

## The scorecard is built from evidence a contractor cannot self-report

Attendance capture rate, minimum-wage breaches, unreviewed anomalies, missing
inductions. Weights say what the business actually cares about: **a wage below
the notified floor costs 30 points** — by an order of magnitude the worst thing
on the table — against 2 points for an unreviewed flag.

## Not yet done

- No charts or trends; everything is current-state
- No wage-period approval flow (that arrives with payouts)
- No worker detail view or dispute handling
- English only
- No visual regression testing; the tests assert behaviour and wording, not
  layout
