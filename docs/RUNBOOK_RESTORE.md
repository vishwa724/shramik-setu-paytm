# Runbook — restoring the database

Written to be followed by somebody who did not build this, at an hour they
would rather be asleep.

The claim this runbook exists to make true: **the restore has been rehearsed.**
An unrehearsed restore is a hope, not a plan, and the failure is only ever
discovered on the morning it matters.

---

## What is backed up, and how often

A `backup` container runs `scripts/backup.sh --loop` and takes one dump a day
into the `db-backups` volume. Fourteen are kept.

Each dump is **verified as it is written**: the script reads the archive back
with `pg_restore --list` and refuses to count it as a backup unless it contains
at least five tables. A dump that fails that check is renamed `.suspect` and,
if `ALERT_WEBHOOK` is set, an alert goes out. A file that cannot be listed is
not a backup.

```bash
# What have we got?
docker compose exec backup ls -lht /backups | head
```

---

## Restoring

### 1 · Into a scratch database, to check a backup is good

This is the safe form and the one to use when you are not yet certain what
went wrong. It never touches the live database.

```bash
docker compose exec backup bash scripts/restore.sh
```

It restores the newest dump into `shramik_restore_check` and then answers the
questions somebody would actually ask:

```
  migrations applied : 13
  workers            : 60
  attendance rows    : 2140
  ledger entries     : 4082
  broken chain links : 0
✓ append-only rules survived the restore
✓ restore verified in shramik_restore_check
```

**All five lines matter.** In particular:

- `broken chain links` must be `0`. A restored ledger whose hash chain is
  broken is a restored ledger nobody should rely on.
- The append-only check is not decoration. It attempts an `UPDATE` against
  `ledger_entry` and confirms nothing changed. If the rules did not survive
  the restore, the copy would accept edits the original refuses and the tamper
  evidence would be gone without anybody noticing.

### 2 · Over the live database

Only once step 1 has passed on the dump you intend to use.

```bash
docker compose stop api                       # stop writes first
docker compose exec backup env TARGET_DB=shramik bash scripts/restore.sh /backups/shramik-<stamp>.dump
docker compose start api
./scripts/demo-smoke.sh                       # prove every role still works
```

Stopping the API first is not optional. Restoring underneath a running
application leaves it holding connections to a database that is being dropped.

### 3 · A specific older backup

```bash
docker compose exec backup bash scripts/restore.sh /backups/shramik-20260829T234615Z.dump
```

---

## What this does NOT give you

Stated plainly, because the gap is the thing that will bite:

- **No point-in-time recovery.** Daily dumps mean up to twenty-four hours of
  loss. If that is unacceptable — and for wage records at scale it should be —
  the answer is WAL archiving or a managed Postgres with PITR, not a shorter
  backup interval.
- **The backups live on the same host.** A volume on the same machine survives
  a bad migration and does not survive the machine. Shipping them off-host is
  the first thing to add for anything beyond a demonstration.
- **No standby.** Recovery means restoring, which means downtime measured in
  minutes. A streaming replica would make it seconds, and is worth having
  before this carries a real payroll.

---

## Rehearsal log

Keep this honest. A runbook whose last rehearsal predates the current schema
is a document, not a plan.

| Date | Dump | Result |
|---|---|---|
| 2026-08-29 | `shramik-20260829T234615Z.dump` | 13 migrations, 60 workers, 2,140 attendance rows, 4,082 ledger entries, chain intact, append-only rules survived. |
