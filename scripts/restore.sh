#!/usr/bin/env bash
#
# Restore a backup into a SEPARATE database and prove it is intact.
#
#   ./scripts/restore.sh                        newest backup -> shramik_restore_check
#   ./scripts/restore.sh path/to.dump           a specific one
#   TARGET_DB=shramik ./scripts/restore.sh f     restore over a real database
#
# It restores into a scratch database by default, on purpose. The common way
# to lose data is a restore aimed at the database you still have.
set -uo pipefail

DIR="${BACKUP_DIR:-/backups}"
ADMIN_URL="${ADMIN_URL:-${DATABASE_URL:-postgres://localhost:5432/postgres}}"
TARGET="${TARGET_DB:-shramik_restore_check}"

say()  { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

FILE="${1:-}"
if [ -z "$FILE" ]; then
  FILE=$(ls -1t "$DIR"/shramik-*.dump 2>/dev/null | head -1) \
    || die "no backups in $DIR"
  [ -n "$FILE" ] || die "no backups in $DIR"
fi
[ -f "$FILE" ] || die "no such file: $FILE"
say "restoring $(basename "$FILE") into $TARGET"

# Connect to the maintenance database to create the target.
BASE="${ADMIN_URL%/*}"
psql "$BASE/postgres" -v ON_ERROR_STOP=1 -qc \
  "DROP DATABASE IF EXISTS $TARGET" >/dev/null || die "could not drop $TARGET"
psql "$BASE/postgres" -v ON_ERROR_STOP=1 -qc \
  "CREATE DATABASE $TARGET" >/dev/null || die "could not create $TARGET"

pg_restore --dbname="$BASE/$TARGET" --no-owner --no-privileges "$FILE" \
  >/dev/null 2>&1 || say "pg_restore reported warnings (usually ownership) — continuing"

# ── prove it ────────────────────────────────────────────────────────────────
# A restore that runs is not a restore that worked. These are the questions
# somebody would actually ask on the morning they need this.
q() { psql "$BASE/$TARGET" -tAqc "$1" 2>/dev/null | tr -d '[:space:]'; }

workers=$(q "SELECT count(*) FROM worker")
attendance=$(q "SELECT count(*) FROM attendance_event")
ledger=$(q "SELECT count(*) FROM ledger_entry")
broken=$(q "SELECT count(*) FROM verify_ledger_chain()")
migrations=$(q "SELECT count(*) FROM schema_migrations")

printf '\n'
printf '  migrations applied : %s\n' "${migrations:-?}"
printf '  workers            : %s\n' "${workers:-?}"
printf '  attendance rows    : %s\n' "${attendance:-?}"
printf '  ledger entries     : %s\n' "${ledger:-?}"
printf '  broken chain links : %s\n' "${broken:-?}"
printf '\n'

[ -n "$migrations" ] && [ "$migrations" -gt 0 ] || die "no schema — the restore did not take"
[ "${broken:-1}" = "0" ] || die "the ledger hash chain is broken in the restored copy"

# The append-only rules must survive a restore. If they did not, the restored
# database would accept an UPDATE the original refuses, and the tamper
# evidence would be gone without anybody noticing.
if [ "${ledger:-0}" != "0" ]; then
  before=$(q "SELECT sum(amount_paise) FROM ledger_entry")
  psql "$BASE/$TARGET" -qc "UPDATE ledger_entry SET amount_paise = 1" >/dev/null 2>&1
  after=$(q "SELECT sum(amount_paise) FROM ledger_entry")
  [ "$before" = "$after" ] \
    || die "the ledger accepted an UPDATE after restore — the append-only rules did not survive"
  ok "append-only rules survived the restore"
fi

ok "restore verified in $TARGET"
