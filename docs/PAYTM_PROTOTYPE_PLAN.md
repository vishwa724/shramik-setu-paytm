# Paytm hackathon prototype: build plan

Goal: a working demo of the pitch's core journey by **Sun 20 Dec 2026**, offline in Mumbai.
The rules: "a working demonstration of the core journey, with AI doing the central job.
Mock screens or a slide walkthrough do not count."

Spec: the one-page pitch (Shramik Setu x Paytm), final as of 16 Dec 2026.

## What the demo must show (the core journey, about 5 minutes)

1. A worker (Hindi speaker) **asks by voice** how much they have earned. The agent answers from the real ledger.
2. The worker **asks for an advance**. The **underwriting model** sets a limit from the ledger. It never exceeds 50% of earned, unpaid wages, and it leaves out anomaly-flagged days. The agent states the reasons in plain Hindi.
3. The agent **reads the key fact statement** from the lender's fixed text, never generated, and records **voice consent** for that purpose.
4. The **mock lender** disburses to the worker's mock bank account. A **mock UPI Autopay** mandate is registered, and the ledger records the advance.
5. **Anomaly scoring** (run before payday, which moves the books into January): a padded muster (ghost worker) is scored high on the dashboard, and its days drop out of the advance base.
6. **Payday is simulated**: wages are paid by bank transfer, Autopay collects, and the repayment metric updates on the lender dashboard.
7. The worker **raises a complaint by voice** (wrong attendance); it goes to the existing grievance module after the worker confirms. *Cut for the finale:* the accident claim against the group cover using the nominee; no agent tool for it exists.
8. **Bhojpuri, best effort**: typed Bhojpuri works end to end, and the agent replies in Bhojpuri text. Live speech stays in Hindi.

Everything outside these steps stays out of scope.

## What is real and what is mocked (said aloud in the demo)

| Part | Status |
| --- | --- |
| Ledger, attendance, consent, grievances | Real (existing Shramik Setu OS code and database) |
| Underwriting model, anomaly model | Real models, **trained on synthetic data** |
| Voice agent | Real: Claude for dialogue and tool use, Sarvam for Hindi speech in and out |
| Lender, KYC, disbursal, UPI Autopay, insurer | **Mocked** sandboxes with the same shape as the real flows; labelled MOCK in the UI |

## Architecture

```
worker phone (web, mobile-sized)  --audio/text-->  core: /v1/voice/turn
                                                      |-- Sarvam STT (hi-IN) / TTS
                                                      |-- Claude (tools below)
                                                      |-- tools -> core modules
core (NestJS, existing) + new modules:
  advance    offer, consent, accept, payday repay  -> ledger entries (WORKER_ADVANCE_RECEIVABLE)
  risk-client  calls the risk service
  insurance  group cover, nominee, claim (mock insurer)
  voice      turn handling, tool dispatch, audio
risk service (Python, FastAPI + scikit-learn, new):
  /limit     gradient-boosted model + reason codes
  /anomaly   isolation forest over attendance features
  trained by scripts/synth.py on generated workers, sites, musters and repayments
sandbox service (new, Node, all MOCK):
  lender: KYC status, loan create, disburse;  UPI: mandate create, execute;  insurer: claim
dashboard (existing React app) + new pages:
  Lending: consented workers' ledger summary, limit and reason codes, anomaly scores,
           live repayment metric (target 97%, kill line 90%), "simulate payday" button
```

Voice agent tools (Claude tool use; each one calls core, never the database directly):
`get_balance`, `get_advance_offer`, `read_kfs` (returns the fixed text), `record_consent(purpose)`,
`accept_advance(amount)`, `get_nominee` / `set_nominee`, `file_accident_claim`, `raise_grievance`.
Money-moving tools need a consent record for that purpose and an explicit spoken yes in the same session.

## Safety rails in the prototype

- No real money, KYC, bank, UPI or insurer calls. Sandboxes only, labelled MOCK.
- Synthetic workers only. No real names, phone numbers or Aadhaar.
- API keys sit in a local `.env` that you fill in. Never committed, logged or sent to the agent.
- The model cannot exceed the 50% policy ceiling. A hard check in core enforces it, not the model.
- The key fact statement is fixed text. Claude may only call `read_kfs`, never paraphrase terms.

## New core work the plan depends on (from the plan audit, 16 Dec)

The existing code does not provide these; each is new work, with tests:

1. **Eligible earnings:** a server-side query of earned, unpaid wages that leaves out anomaly-flagged
   days and enforces the 50% ceiling before any offer goes out. The balance view does not do this.
2. **Advance flow:** offer, accept, disburse posting and payday repayment posting. Each is an
   idempotent, balanced group written through `post_ledger_group` (db/migrations/006_ledger.sql).
3. **Voice consent:** a migration adding a `VOICE` consent channel. The artefact is a hash of the
   notice or KFS version and the worker's transcribed words; the audio itself is not kept. Playing the KFS and recording consent are separate,
   audited steps. Every money-moving tool checks the purpose-specific consent record first.
4. **Worker session:** the worker phone signs in as the synthetic demo worker through the existing
   OTP and demo-login path. The agent's tools act with that worker's token, never a service credential.
5. **Payday state model:** the sandbox emits wage-credit and Autopay-debit events. Core posts the
   repayment legs, and the dashboard metric is computed from those postings only, never stored.
6. **Nominee:** a new synthetic nominee table with insurance consent. An emergency contact is not a
   nominee.

## Schedule (one working end-to-end slice every day)

| Day | Work | Checkpoint (end of day) |
| --- | --- | --- |
| Wed 16 (tonight) | Plan and audit; repo; local DB; synthetic data generator | DB up, 32/32 invariants pass |
| Thu 17 | Items 1, 2, 4, 5 above; risk service v1 (limit model and reason codes); lender and UPI sandboxes; **a text chat agent** with Claude tools | **Steps 1-5 run end to end by typed Hindi**, with tests |
| Fri 18 | Item 3 (voice consent); Sarvam speech in and out; worker phone web app; anomaly model | **Steps 1-5 run by voice**; step 7 runs by API |
| Sat 19 | Lending dashboard page; item 6 and the claim; grievance by voice; Bhojpuri text; rehearsal x3; demo video; public GitHub repo (on your approval) | Whole 5-minute script runs twice without a fix |
| Sun 20 | Event. Laptop demo on local services, plus a recorded fallback video | - |

Cut line if behind: drop step 8 first, then step 6's claim (keep grievance), then the dashboard polish.
Never cut steps 1-5. If Thursday's checkpoint slips, Friday's voice work waits until the typed slice runs.

## Risks

- Sarvam may not handle Bhojpuri or Maithili speech: live speech stays in Hindi (decided).
- Venue Wi-Fi: Claude and Sarvam need internet. Bring a phone hotspot and the recorded video.
- Claude latency over voice: keep the replies short and stream TTS if needed.
- The model is only as good as the synthetic data. Say so in the demo, and show the reason codes.

## Submission items

Pitch PDF (the doc), a demo link (Google Drive video), the GitHub repo link (a new public repo,
created only after you approve its name), and the Paytm ₹10 UPI task (done by you).

## Build log

**Thu 17 slice (built 16 Dec night):**

- Migration 017: offers, KFS playbacks, advances, rail events (append-only), nominee table, the `VOICE`
  consent channel, and `advance_eligible_paise()`, which leaves out flagged days.
- `services/core/src/advance`: balance, offer (risk model, then the policy ceiling), fixed-text KFS
  (hashed and recorded), CREDIT consent, accept (re-checks everything server-side; idempotent; one
  open advance per worker), MOCK lender disbursal, MOCK payday (wage credit, then Autopay), and a
  metric computed from ledger postings.
- Change from the plan: the MOCK lender and UPI rails run inside core (`RAILS_MODE=mock`), not as a
  separate Node service. Every event is written to `rail_event` with `mock = true`.
- `services/core/src/agent`: a typed agent on Claude Haiku 5.5 with six tools. It runs with the worker's
  own token. Accept is refused unless the KFS was played in an earlier turn. The KFS text goes to the
  phone verbatim and never through the model.
- Checks:
  - `scripts/paytm-e2e.sh`: 18 of 18 pass over the API.
  - `test/agent.spec.ts`: 5 gate tests pass.
  - Full core suite: 220 of 220 pass, with one attendance test flaky once.
- Run it: `scripts/paytm-dev.sh risk` and `scripts/paytm-dev.sh api` (port 3100). The database is
  rebuilt with `DEMO_DB=paytm_demo ./scripts/demo.sh reset`.
- Audit, 16 Dec: Codex luna was the maid (4 leads) and Codex astra the Mistress (12 findings).
  Gemini was out (Google Cloud billing disabled) and Grok had no credits. All 16 were fixed except
  half of one; e2e is now 25 of 25 and the core suite 236 of 236. The fixes:
  - **Yes-check:** a strict whole-reply yes on the server for consent, accept and return.
  - **Agent:** consent only after a fixed notice heard in an earlier turn; turns serialised per
    session; a KFS or notice counts only once its turn has completed.
  - **Eligibility:** eligible wages cut off at the business date; checks and disbursal now happen in
    one locked transaction.
  - **Data:** loan data is readable only by the worker or the platform.
  - **Payday:** the MOCK payday pays the wages on the ledger once per worker and period. The business
    date moves forward with simulated paydays.
  - **Metric:** counts only matured cohorts, a failure counts at once, and clearance is the net
    receivable, reversals included.
  - **Replay:** a replayed accept returns the stored terms.
  - **Offer validity:** an offer stays open for 3 working days.
  - **KFS text:** promises only what is built: a 1-day look-up return with no fee (now built), and
    the statement kept in the app.
  - **Not yet built:** the lender's standard KFS document with its APR computation sheet (Sat 19).
- Still to do: a live run of the agent, which needs `ANTHROPIC_API_KEY` in `services/core/.env` or
  `ant auth login`. Reset the database before rehearsals, because e2e moves the business date to the
  January payday.

### Sat 19 Dec: phone app and voice

- **Phone web app:** `apps/worker-phone/index.html`, served by core at `http://127.0.0.1:3100/phone/`.
  It has demo sign-in, a wage card, mic and text input, and "मेरा ऋण" (the stored statement, with a
  no-fee return on the first day).
- **Voice turn:** `POST /v1/voice/turn`. Sarvam turns the worker's speech into text (saaras:v4,
  hi-IN), the agent answers, and Sarvam speaks the answer back (bulbul:v3).
  - The consent notice and the KFS are spoken from the server's fixed text, before the reply.
  - If Sarvam fails, the page shows the text and speaks it with the phone's own voice.
- **Mic:** the browser allows the microphone on localhost only. For the demo, use the laptop's
  browser at phone size. A real phone would need HTTPS.
- **Checks:** `test/voice.spec.ts`, 9 tests with Sarvam stubbed. The core suite passes 245 of 245.
- **Run live on 20 Dec:** with the keys from OpenCode (`scripts/paytm-dev-opencode-keys.sh`). A Hindi
  text turn, a spoken turn, and the full advance flow all worked.

### Sun 20 Dec (early): lending dashboard

- **Page:** Lending, in the compliance dashboard, for platform admins only. Run it with
  `scripts/paytm-dev.sh dashboard` and open `http://127.0.0.1:5173/lending`.
- **Lender's book** (`GET /v1/advance/lending/book`): only workers with CREDIT consent in force, by
  Shramik ID. It shows days, earnings, the 50% ceiling, the model's limit and reasons, and each
  advance. It also has the repayment metric and a MOCK payday button.
- **Attendance risk** (`GET /v1/advance/lending/attendance-risk`): platform only, never shared with
  the lender.
- **Anomaly model:** "Run anomaly model" (`POST /v1/advance/lending/score-attendance`) scores every
  mark with the risk service's isolation forest. A mark scoring 0.8 or more gets `MODEL_ANOMALY`
  (migration 018). It goes to the review queue, and its wages leave the advance base.
- **Demo data:**
  - Seed `004b`: a padded muster of three ghost "workers" that passes every rule in the attendance
    trigger. The model scores their marks 0.94 and adds no new flags on real workers.
  - Seed `007`: CREDIT consents for 12 real workers and the ghosts. SSD-000010 is left out, because
    their consent is recorded live in the demo.
  - Before the model runs, each ghost is offered ₹700. After it runs, each is offered ₹0 and
    declined. This is demo step 7.
- **Checks:**
  - `Lending.test.tsx` (2 tests); the dashboard passes 55 of 55.
  - Core passed 245 of 245. Later full runs each had one or two unrelated failures, in a different
    suite each time (admin, grievance, jurisdiction); each passes alone. Suites interfere with each
    other; this is not caused by this change.
  - e2e passes 25 of 25.
- **Audit:** Codex luna made 7 findings: 3 fixed, 1 documented, 3 rejected.


### Sun 20 Dec (night): rehearsal and whole-prototype audit

- **Speech:** clips are made after the words are on screen (`speak: 'later'`, `POST /v1/voice/speak`),
  fetched in parallel, played in order, at 8000 Hz (`SARVAM_SAMPLE_RATE`). Words appear in about
  2–12 s; all audio in 5–29 s. A clip Sarvam does not return in 25 s is spoken by the phone's own voice.
- **Agent:** always आप/रउआ, dates said as "7 जनवरी". A yes counts only in the turn right after the notice
  or statement; an unclear answer is asked again and the next answer still counts. A loan, consent or
  complaint that went through is always told to the worker, even if the assistant fails afterwards. The
  worker can withdraw lender-sharing consent (`withdraw_consent`). Model calls time out at 30 s.
- **Money and privacy:** employers and contractors no longer see or reverse lender postings; a day a
  reviewer marks legitimate counts again (migration 019); a reversed accrual and its reversal cancel out;
  offers from a paid wage period are refused; consent lasts to the month's end; "हाँ?" is not a yes;
  anomaly scoring takes the same per-worker lock as an acceptance.
- **Demo safety:** the API listens on 127.0.0.1 only; the direct offer/KFS/consent/accept routes skip the
  agent's gates and are off unless `ADVANCE_DIRECT_API=on` (the e2e harness); the phone renews its
  sign-in, waits until a notice or statement has been read out before taking an answer (muting
  releases it), and gives up on a turn after 60 s.
- **Known limits:** the server knows the text reached the phone, not that the worker heard it; consent
  expiry follows the wall clock, not the simulated business date; the accident claim is cut.
- **Checks:** core 256/256 (the cross-suite transport flake still appears in some runs), agent + voice
  41/41, dashboard 55/55, e2e 27/27 (`API=<harness on 3101> DEMO_API=<demo API> scripts/paytm-e2e.sh`).
  Rehearsal: balance, offer, consent and statement, accept, complaint, Bhojpuri, anomaly model,
  payday, metric 100% on target.
- **Audits:** Codex astra high (maid Gemini carbon medium): 17 findings, all acted on. Re-audit by
  Gemini carbon high: 9 fixed, 8 partly fixed, 9 new faults; 8 of those fixed, 1 left as a limit
  (consent expiry by wall clock).
