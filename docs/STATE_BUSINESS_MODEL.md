# Business model at state scale

Working paper. Replaces nothing in `NATIONAL_SCALE_ESTIMATE.md` — that paper
costs a single national programme, which is still the right shape if the Union
government moves. This one costs the route actually being taken: four state
governments, approached separately, paying separately, adopting at different
speeds and possibly not all adopting at all.

The two answers differ by a factor of three to four per worker. That is not an
error in either. It is the price of the state route, and it should be understood
before it is quoted.

Every figure is a bottom-up estimate from stated assumptions. Assumptions are
written down so they can be replaced.

---

## 1 · What changes when the buyer is a state

| | National programme | Four state contracts |
|---|---|---|
| Buyers | One | Four, sequential, each with its own cycle |
| Population | ~5 crore | ~95 lakh at full adoption of all four |
| Fixed platform cost | Spread over 5 crore | Spread over 95 lakh |
| Field coordination | One rollout machine | Four, none of which consolidates |
| Integration work | One set of central systems | Four boards, four wage regimes, four helplines |
| Failure mode | All or nothing | One state can say no without killing the rest |

The last row is why the route is worth taking despite the first five.

---

## 2 · Cost structure

### 2.1 Fixed — independent of how many states, ₹ crore a year

| Head | ₹ cr/yr | Note |
|---|---:|---|
| Engineering and product (6–9 people) | 3.5 – 5.5 | Backend, mobile, web, security, SRE |
| Security assurance, independent audit, DPDP compliance | 0.6 – 1.0 | Third-party review is not optional for this data |
| Core platform infrastructure | 0.7 – 1.1 | Multi-tenant base, HA, DR, non-production |
| Management, legal, insurance, finance | 0.5 – 0.9 | |
| **Total fixed** | **5.3 – 8.5** | Call it **₹6–8 crore** |

This number barely moves between one state and four. It is the whole commercial
problem, and it is why state number one cannot be asked to carry it.

### 2.2 Variable — destination state, per worker per year

The destination state is where attendance is actually captured, so it carries
the cost of capture.

| Head | ₹/worker/yr |
|---|---:|
| Incremental compute, storage, backup | 4 – 7 |
| Messaging — OTP and wage confirmations, ~25/year | 5 – 8 |
| Helpdesk in the state's languages | 6 – 10 |
| Field coordination, supervisor onboarding, contractor liaison | 5 – 9 |
| **Total** | **20 – 34** (midpoint **₹27**) |

### 2.3 Variable — source state, per enrolled worker per year

A source state is reading a record produced and paid for somewhere else. It
pays for enrolment at origin and for the desk that answers families. It does
not pay for attendance volume, and should never be quoted as though it does.

| Head | ₹/worker/yr |
|---|---:|
| Enrolment and consent capture at origin, amortised over ~3 years | 5 – 9 |
| Family-contact desk and grievance intake | 4 – 7 |
| Compute and storage for the read path | 1 – 2 |
| **Total** | **10 – 18** (midpoint **₹14**) |

Plus a per-source-state fixed of **₹1.2–1.8 crore a year** — state view
configuration, welfare-board integration, the audit log, and district outreach
coordination. This is what the ₹1.5 crore access charge covers.

---

## 3 · Price

| | Unit | Price | Variable cost | Contribution |
|---|---|---:|---:|---:|
| Destination state | per worker-day recorded | **₹0.20** (₹55/yr) | ₹27 | **₹28** |
| Source state | per resident worker enrolled per year | **₹25** | ₹14 | **₹11** |
| Source state | flat platform access | **₹1.5 cr/yr** | ₹1.2–1.8 cr | ≈ 0 |

The destination unit is deliberately a per-worker-day rate. A works agency
costs labour that way, and twenty paise against a Zone I minimum wage is
about **three-hundredths of one per cent of the wage bill being recorded** —
a number that survives being repeated by somebody who was not in the room.

The source access charge is priced at cost, not at margin. A sending state has
less money than a receiving one and a weaker claim on the cess; pricing its
fixed component above cost would lose Bihar and Odisha to save very little.

---

## 4 · The four states, at maturity

Coverage assumptions are the load-bearing numbers here and are the first thing
a reviewer should attack.

| State | Role | Assumed coverage | Revenue ₹ cr/yr | Contribution ₹ cr/yr |
|---|---|---:|---:|---:|
| Maharashtra | Destination | 20 lakh on site | 11.0 | 5.6 |
| Bihar | Source | 15 lakh enrolled | 5.25 | 1.65 |
| Odisha | Source | 10 lakh enrolled | 4.0 | 1.10 |
| Uttar Pradesh | Both | 25 lakh on site + 25 lakh enrolled | 21.5 | 9.75 |
| **All four** | | **95 lakh** | **41.75** | **18.1** |

Against fixed cost of ₹6–8 crore, full four-state adoption yields a surplus of
roughly **₹10–12 crore a year**. That is a real business and a modest one. It
arrives in year four at the earliest.

**Blended rate: ₹41.75 crore ÷ 95 lakh ≈ ₹44 per worker per year**, against
₹10–16 in the national paper. The difference is entirely the fixed cost divided
by a twentieth of the population, plus four field organisations where a national
programme would have one. If the Union route later opens, the per-worker price
falls; it does not rise.

---

## 5 · Break-even

Contribution needed to cover mid-case fixed cost: **₹7 crore a year**.

| Combination | Contribution | |
|---|---:|---|
| Maharashtra alone, full coverage | ₹5.6 cr | short |
| Maharashtra + Odisha | ₹6.7 cr | about even |
| Maharashtra + Bihar | ₹7.25 cr | over |
| Uttar Pradesh alone, full coverage | ₹9.75 cr | over |

**Break-even is one large destination state at full coverage plus one source
state — or Uttar Pradesh on its own.** Everything before that is funded from
somewhere other than state revenue, and the plan must say where.

Two honest consequences:

1. **The pilots do not pay for the platform.** Four pilots at the prices in §6
   total ₹2.7 crore of one-off revenue against ₹6–8 crore a year of fixed cost.
   Pilots buy credibility and a reference, not runway.
2. **The gap between first contract and break-even is 24–36 months** and needs
   ₹8–14 crore of non-state funding — grant, seed, or a strategic partner.
   SISFS, SAMRIDH and the state innovation funds are the obvious instruments;
   they were listed in the national deck and remain the right list.

---

## 6 · Pilot pricing, built up

### Maharashtra — ₹75 lakh, 25,000 workers, one works agency, 6 months

| Head | ₹ lakh |
|---|---:|
| State-specific engineering — wage notifications, Board integration, state view | 18 |
| Field rollout — 5-person team, ~40 sites, supervisor onboarding, travel | 24 |
| Helpdesk — 3 agents, 3 languages | 8 |
| Dedicated India-region environment, HA and backup | 4 |
| Messaging (~6 lakh SMS) | 1.5 |
| Independent evaluation — baseline, midline, endline | 7 |
| Programme management and reporting | 6 |
| Contingency | 6.5 |
| **Total** | **75** |

### Bihar — ₹45 lakh, 20,000 departing workers, two districts, 6 months

| Head | ₹ lakh |
|---|---:|
| State view, Board and helpline integration | 12 |
| Block-level enrolment teams and consent capture | 15 |
| Family-contact desk — 2 agents, Hindi/Bhojpuri/Maithili | 5 |
| Infrastructure share | 2 |
| Messaging | 1 |
| Independent evaluation | 5 |
| Programme management | 4 |
| Contingency | 1 |
| **Total** | **45** |

### Odisha — ₹40 lakh, 15,000 departing workers, Ganjam + one western district

| Head | ₹ lakh |
|---|---:|
| State view, Board and helpline integration | 11 |
| Block-level enrolment teams and consent capture | 13 |
| Family-contact desk — 2 agents, Odia and Hindi | 4 |
| Infrastructure share | 2 |
| Messaging | 1 |
| Independent evaluation | 5 |
| Programme management | 3 |
| Contingency | 1 |
| **Total** | **40** |

### Uttar Pradesh — ₹1.1 crore, 30,000 workers, both halves, 6 months

| Head | ₹ lakh |
|---|---:|
| State-specific engineering, both halves | 26 |
| Field rollout at the works package | 22 |
| District enrolment at the sending end | 18 |
| Helpdesk and family-contact desk | 10 |
| Infrastructure | 5 |
| Messaging | 2 |
| Independent evaluation, both halves | 10 |
| Programme management | 9 |
| Contingency | 8 |
| **Total** | **110** |

**Total across four pilots: ₹2.7 crore.**

---

## 6A · Implementation outlay — delivery cost and proposed price

**This section is the reason this document does not travel with the proposals.**
It holds two sets of numbers, and only one of them is quoted to a State.

The proposals quote a **proposed outlay** — the price of delivering the
programme under a fixed-price contract. This section additionally records the
**delivery cost estimate** built up head by head, because a price you cannot
trace back to a cost is a price you cannot defend in a negotiation, cannot
protect a margin on, and cannot cut intelligently when a department asks you to.

Ratio applied: **2.5× on delivery cost**, uniform across heads. It carries
margin, overhead, financing, and the delivery risk of a fixed-price first-of-kind
government programme where scope moves and the price does not.

### Maharashtra — destination, 20 lakh workers

| Head | Cost ₹ cr | Priced ₹ cr |
|---|---:|---:|
| Worker enrolment, consent capture and Shramik cards | 12.5 | 31.3 |
| Supervisor onboarding and training — ~44,000 supervisors | 12.0 | 30.0 |
| Communication, social media and digital outreach | 5.0 | 12.5 |
| Programme office, 24 months | 5.0 | 12.5 |
| Contractor onboarding and roll migration — ~7,000 entities | 4.5 | 11.3 |
| Integration — Board, wage notifications, State view, grievance routing | 3.0 | 7.5 |
| Infrastructure build-out — India region, HA, DR | 2.5 | 6.3 |
| Change management, department and contractor chain | 2.0 | 5.0 |
| e-Shram reconciliation and data migration | 1.5 | 3.8 |
| Independent security review and DPDP audit | 1.0 | 2.5 |
| Contingency at 10% | 4.9 | 12.3 |
| **Total** | **≈ 54** | **135** |

Per worker: **₹270 cost, ₹675 priced.**

### The other three, in summary

| State | Coverage | Cost ₹ cr | Priced ₹ cr | Priced per worker |
|---|---|---:|---:|---:|
| Maharashtra | 20 lakh on site | ≈ 54 | **135** | ₹675 |
| Bihar | 15 lakh enrolled | ≈ 33 | **82** | ₹547 |
| Odisha | 10 lakh enrolled | ≈ 25 | **62.5** | ₹625 |
| Uttar Pradesh | 25 lakh + 25 lakh | ≈ 87 | **216** | ₹432 |
| **All four** | **95 lakh** | **≈ 199** | **495.5** | ₹522 |

Pilots, priced the same way: Maharashtra ₹1.9 cr, Bihar ₹1.1 cr, Odisha ₹1 cr,
Uttar Pradesh ₹2.75 cr — **₹6.75 crore across four**, against ₹2.7 crore of
delivery cost.

### Communication and digital outreach — the head that was missing

Added at ₹3–8 crore of delivery cost per state depending on size. It is not
padding, and it is the head this author is best placed to deliver: a worker-facing
campaign in state languages across social platforms, radio and IVR, short video,
on-ground collateral at sites and blocks, and a public dashboard. Adoption is the
binding constraint on every figure in this paper — a system nobody enrols in
costs the same and returns nothing — and this is the only line that moves it.

### Consequences to keep in view

**1 · Procurement threshold.** At ₹135 crore and ₹216 crore these are well past
any single-source or nomination threshold. A state will have to tender. That
means an RFP written — quite possibly from this document — and competitors
bidding against it. This runs directly into the standing concern about the idea
being copied. The pilot at ₹1–2.75 crore is very likely still within direct
sanction; **the full programme is not.** If protecting authorship matters more
than programme size, the sequencing is: pilot on direct sanction, establish
incumbency and a working reference, then bid the main programme from a position
no new entrant holds.

**2 · Operating charge is still at delivery cost.** The 2.5× was applied to the
implementation outlay only, as instructed. Operating is unchanged: ₹55 per
worker per year against ₹27 of variable cost, which after the ₹6–8 crore of
fixed cost is a thin recurring margin. Two options, both defensible, neither
chosen yet:
   - leave it thin deliberately — the recurring charge is what a department
     scrutinises every year, and a low one is hard to argue with; take the
     return on implementation instead; **or**
   - lift it to ₹85–110 per worker per year, which is still under a rupee a day
     and puts the recurring business on a proper footing.

   **This is an open decision.** Left as-is, the recurring line roughly covers
   itself and the business is an implementation business.

**3 · Margin is not disclosed and does not need to be** — no bid discloses it.
But the proposals no longer claim the figures are a bottom-up estimate open to
line-by-line examination, because with the ratio applied that claim would be
false. They say *proposed outlay, firm on scope confirmation*, which is accurate
and is what a fixed-price bid says.

**4 · If a department demands a cost breakdown**, give the head-by-head priced
table — which is real, internally consistent and sums correctly — not this one.
Do not present the cost column as the price, and do not present the price column
as cost.

### Payment stages

Common to all four, and deliberately back-loaded:

| Stage | Trigger | Share |
|---|---|---:|
| 1 | Letter of Award | 10% |
| 2 | Mobilisation — programme office, nodal officers, integration design signed off | 10% |
| 3 | Pilot launch — first district or works package live | 15% |
| 4 | Pilot acceptance — six-month evaluation on the department's criteria | 15% |
| 5 | 25% of target coverage | 15% |
| 6 | 50% of target coverage | 15% |
| 7 | Full coverage and State view go-live | 15% |
| 8 | Retained six months past full coverage, on sustained operation | 5% |

A fifth before anything is live; a twentieth held back past completion. Both
facts are worth saying out loud to a department that has been burned before.

---

## 7 · Reconciling with the national paper

`NATIONAL_SCALE_ESTIMATE.md` puts Phase 1 — one corridor, six months — at
**₹15–25 crore**. The state pilots above are ₹40 lakh to ₹1.1 crore. The
difference is real and needs an answer ready, because a state official who has
read both will ask.

- The national Phase 1 covers a **full corridor at both ends**, several lakh
  workers, integration with central systems, and a central programme
  organisation. These pilots are one state, one district or one works agency,
  and tens of thousands of workers.
- Adjusted for population the two are within the same order: ₹15–25 crore for
  ~5 lakh workers is ₹300–500 per worker for six months; ₹75 lakh for 25,000 is
  ₹300 per worker for six months. **They agree.**

That said, the national Phase 1 figure was built top-down and this one
bottom-up, and the bottom-up build is the more defensible of the two. The
signed PMO submission cannot be changed, and should not be — but if the
national figure is ever restated, restate it downward and say why.

**The rollout phases do not reconcile, and the reason is scope, not
arithmetic.** The national paper puts Phases 2 and 3 together at ₹190–290 crore
for national coverage — roughly ₹40–60 per worker one-time. The state model
costs enrolment at ₹270 per worker before pricing. The difference is that the
national figures assumed enrolment rides on existing e-Shram registration with
no fresh consent capture and no physical card, while the state model does both
properly. Both are coherent; they are costing different programmes. If anyone
puts the two documents side by side, that is the answer — and it is also why
the card lever in the state proposals is named as the department's own choice.

---

## 8 · How a state can actually pay

The price matters less than whether there is a head to book it under. Four
routes, best first.

1. **A condition of contract on the works agency.** The cleanest by a wide
   margin for a destination state. MMRDA, MSRDC, Maha Metro or the PWD writes
   attendance recording into the tender conditions; the contractor bears it as
   a compliance cost, like the register it already pays somebody to keep.
   **No state budget line, no procurement of software by the department, and
   no delay.** This should be the opening proposal in Maharashtra.
2. **State Labour Department scheme head.** Ordinary, slow, and requires a
   budget cycle. Reliable once obtained.
3. **BOCW cess, through the State Welfare Board.** The obvious source — the
   money was collected from this population for this purpose. **Caveat that
   must be checked before it is proposed:** section 24(3) of the BOCW
   (RE&CS) Act 1996 caps the Board's administrative expenditure at 5% of total
   expenditure in a financial year. Whether beneficiary identification counts
   as scheme expenditure or administration is arguable and has been argued.
   Verify the current text, any state amendment, and how this Board has treated
   comparable spending, before relying on it in a meeting.
4. **State IT department / e-governance empanelment.** Useful mainly as a
   procurement vehicle once a decision to buy exists.

For a source state, routes 2 and 3 are the realistic ones and route 1 does not
apply — there is no works agency to load the cost onto.

---

## 9 · The vehicle question, which must be settled before any price is quoted

This is a constraint on the author, not on the product, and it binds first.

- **Prior sanction.** Undertaking work for consideration outside employment
  needs prior sanction under the applicable conduct rules. A priced contract
  with a state government, signed personally, is precisely the case those
  rules contemplate. Obtain it in writing before quoting a price to anyone.
- **Intellectual property.** The position that IP in employee work may vest in
  the employer for nominal consideration would, if it applied here, remove the
  asset this model licenses. **Settle it in writing before the first paid
  engagement.** No amount of commercial care survives losing this point.
- **Consequence for sequencing.** Until both are settled, the safe structure is
  an MoU that transfers no money and vests no IP: the state provides a site,
  a department contact and an evaluation; the author provides the system. That
  is also, independently, the fastest way to a first pilot — it removes
  procurement entirely.

**Recommendation: run the first pilot at zero cost under an MoU, and price
from the second.** Quote the numbers in §6 when asked what it costs, so the
value is on the record, then waive the pilot fee explicitly as a stated
contribution. A price named and waived is worth far more than a price never
named.

---

## 10 · Where this model is most likely to be wrong

**Coverage.** The single most load-bearing assumption. If Maharashtra reaches
5 lakh rather than 20 lakh workers, contribution falls to ₹1.4 crore and
nothing works. Coverage depends on whether the state makes recording a
condition of contract or merely permits it — which is a policy decision, not a
sales outcome. **Ask for the condition of contract, not for permission.**

**Adoption sequencing.** The model assumes all four states adopt. Two is more
likely than four. Two adequately chosen states still break even; two poorly
chosen ones — say, both sources — do not, because source contribution per
worker is a third of destination contribution.

**Field cost.** ₹5–9 per worker per year for field coordination is the softest
line in §2.2. Real supervisor onboarding across a dispersed contractor chain
could be double that, which would halve destination contribution.

**Helpdesk.** Same sensitivity as the national paper, and the same reason:
every avoidable confusion becomes a call in a language that needs its own
agent.

**What is unlikely to be wrong:** the infrastructure lines, for the reason
given in the national paper — batched sync collapses the write load by two
orders of magnitude. Also unlikely to be wrong: the fixed cost. Six to nine
people is what this system needs to run safely, and cutting it is cutting
security review or on-call, which are not available for cutting.
