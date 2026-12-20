# Minimum wage verification worklist

Every rate in `db/seed/001_minimum_wage_rates.sql` is invented. All ten rows
carry `notification_ref = 'PLACEHOLDER-VERIFY-BEFORE-USE'` and a null source
URL. This is the worklist for replacing them with notified rates.

**Owner:** whoever holds the compliance brief.
**Cadence:** every April and October, plus whenever a state notifies out of cycle.

---

## Why this blocks a pilot rather than merely needing tidying

The rate is not a display value. Migration `004` raises
`MINIMUM_WAGE_BREACH` and **refuses the insert** when an agreed daily rate
falls below the notified floor, and `deployment.min_wage_at_start_paise`
snapshots the applicable rate onto the engagement so a later revision cannot
retroactively rewrite whether a past wage was lawful.

Seeded with fiction, that machinery does two things, both bad:

- **A rate set too high blocks lawful work.** The contractor cannot create the
  deployment, gets an error naming a wage floor that does not exist, and
  concludes the product is broken. You will not get a second attempt.
- **A rate set too low silently permits underpayment**, and the platform issues
  a compliance register attesting to it. That is worse than having no product:
  the register is the thing a principal employer shows an inspector.

The compliance score in migration `012` weights a minimum-wage breach at 30
points against 2 for an unreviewed flag — the heaviest penalty in the model.
It should be computed from a real number.

---

## What has to be true for each row

`minimum_wage_rate` has citation columns, and they are not decoration. An
inspector asks which notification a figure comes from, and answering in five
seconds is worth more than the figure itself.

| Column | What goes in it |
|---|---|
| `daily_rate_paise` | Notified **total** per day — basic + VDA, in paise. Never a rupee float. |
| `monthly_rate_paise` | The notified monthly figure, not `daily × 26`. Several states notify both and they do not always reconcile. |
| `effective_from` | The date the notification takes effect, **not** the date it was issued or the date you entered it. |
| `notification_ref` | The order number as printed, e.g. `F.No.12(142)/02/MW/VII/`. |
| `notification_date` | Date on the notification. |
| `source_url` | Direct link to the PDF on the department site. Archive a copy — these URLs rot within a year. |

---

## The ten rows

Only two states and two employments are seeded, matching the Bihar/Eastern-UP →
Delhi-NCR pilot corridor. Fifteen minutes per row against the right source.

### Delhi — 4 rows

Zone `DEFAULT` (Delhi does not zone), employment `CONSTRUCTION`.

| Skill | Placeholder ₹/day | Verified ₹/day | Notification | Done |
|---|---:|---:|---|:--:|
| `L0` Unskilled | 695.00 | | | ☐ |
| `L1` Semi-skilled | 766.00 | | | ☐ |
| `L2` Skilled | 843.00 | | | ☐ |
| `L3` Highly skilled | 928.00 | | | ☐ |

**Source:** Labour Department, GNCTD — Minimum Wages notifications.
Delhi revises VDA on **1 April and 1 October**. Delhi's rates are among the
highest in the country and are notified as monthly figures with a derived
daily rate; take the daily figure the notification itself states.

### Haryana — 6 rows

Zone `A` only. **Confirm the zone applies to your pilot site before trusting
any of these** — Haryana zones by district and Gurugram/Faridabad sit in the
higher zone. A site in the wrong zone means every wage check is wrong in the
same direction.

| Employment | Skill | Placeholder ₹/day | Verified ₹/day | Notification | Done |
|---|---|---:|---:|---|:--:|
| `CONSTRUCTION` | `L0` | 462.00 | | | ☐ |
| `CONSTRUCTION` | `L1` | 485.00 | | | ☐ |
| `CONSTRUCTION` | `L2` | 509.00 | | | ☐ |
| `CONSTRUCTION` | `L3` | 534.00 | | | ☐ |
| `WAREHOUSING` | `L0` | 448.00 | | | ☐ |
| `WAREHOUSING` | `L1` | 471.00 | | | ☐ |

**Source:** Labour Department, Haryana. Revised on **1 January and 1 July**,
on a different cycle from Delhi — so a single "check twice a year" reminder
will miss one of them.

> `WAREHOUSING` has no `L2`/`L3` row. Confirm the state actually notifies only
> two grades for this employment; if it notifies four, the missing rows are a
> gap in coverage, not a simplification.

---

## Traps

**Scheduled employment names are not free text.** A state notifies wages for
named scheduled employments, and "construction" may appear as *Building and
Construction*, or be split across *Construction or Maintenance of Roads* and
*Building Operations*. Picking the wrong schedule gives a defensible-looking
figure that is legally the wrong one. Record which schedule you matched.

**Skill grades are a mapping, not a translation.** `L0..L3` are ours. Each
state's own grades must be mapped deliberately, and some notify a fifth grade
or split semi-skilled in two. Write the mapping down next to the rates.

**Central vs state.** Establishments under central-sphere Labour Codes follow
the Chief Labour Commissioner's rates, not the state's. Which applies depends
on the establishment. Ask counsel; do not infer it from the site address.

**The Labour Codes changed the frame.** The Code on Wages introduces a
statutory floor wage below which no state may notify. Rates in force are still
the operative number for the pilot, but check whether the applicable
notification has been reissued under the Code rather than the 1948 Act.

**VDA revisions are the recurring failure.** Rates change twice a year on
cycles that differ by state. A stale rate does not error — it silently permits
underpayment, and the register attests to it. Set two calendar reminders per
state, on that state's cycle.

---

## Applying the verified rates

Do **not** edit the seed file for a database that already holds deployments.
Seeds are for a fresh database; a running system needs an append.

Insert new rows with the new `effective_from`. Existing deployments keep the
rate snapshotted at `min_wage_at_start_paise`, so a revision correctly does not
retroactively make a past lawful wage unlawful.

```bash
psql "$DATABASE_URL" -f db/seed/002_minimum_wage_rates_verified.sql
```

Then confirm nothing is left over:

```bash
psql "$DATABASE_URL" -c \
  "SELECT state, zone, scheduled_employment, skill_grade, effective_from
     FROM minimum_wage_rate
    WHERE notification_ref LIKE 'PLACEHOLDER%'
      AND effective_from <= CURRENT_DATE;"
```

**That query must return zero rows before a single real worker is onboarded.**
