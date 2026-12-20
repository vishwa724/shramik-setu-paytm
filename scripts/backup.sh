#!/usr/bin/env bash
#
# Take a backup, verify it is readable, and prune old ones.
#
#   ./scripts/backup.sh                 one backup, then exit
#   ./scripts/backup.sh --loop          one a day, for the compose service
#
# A backup nobody has restored is a hope, not a plan — so this script also
# verifies what it just wrote, and scripts/restore.sh rehearses the whole
# round trip. See docs/RUNBOOK_RESTORE.md.
set -uo pipefail

DB_URL="${DATABASE_URL:-postgres://localhost:5432/${SHRAMIK_DB:-shramik_dev}}"
DIR="${BACKUP_DIR:-/backups}"
KEEP="${BACKUP_KEEP:-14}"
EVERY="${BACKUP_INTERVAL_SEC:-86400}"
ALERT="${ALERT_WEBHOOK:-}"

say()  { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
bad()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; }

alert() {
  [ -n "$ALERT" ] || return 0
  curl -fsS -m 10 -X POST "$ALERT" -H 'Content-Type: application/json' \
    -d "{\"text\":\"Shramik Setu backup: $1\"}" >/dev/null 2>&1 || true
}

one() {
  mkdir -p "$DIR"
  local stamp file
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  file="$DIR/shramik-$stamp.dump"

  say "backing up to $(basename "$file")"
  # Custom format: compressed, and restorable selectively with pg_restore.
  if ! pg_dump --format=custom --compress=6 --file="$file" "$DB_URL"; then
    bad "pg_dump failed"; alert "FAILED — pg_dump returned non-zero"; return 1
  fi

  # Verify by reading the archive back. A dump that cannot be listed is a file,
  # not a backup, and the difference is only discovered when it is needed.
  local tables
  tables=$(pg_restore --list "$file" 2>/dev/null | grep -c 'TABLE DATA' || echo 0)
  if [ "$tables" -lt 5 ]; then
    bad "archive lists only $tables tables — refusing to call this a backup"
    alert "FAILED — archive verification found only $tables tables"
    mv "$file" "$file.suspect"
    return 1
  fi

  ok "$(du -h "$file" | cut -f1), $tables tables"

  # Prune. Keep the newest $KEEP, never delete the only one we have.
  local n
  n=$(ls -1t "$DIR"/shramik-*.dump 2>/dev/null | wc -l | tr -d ' ')
  if [ "$n" -gt "$KEEP" ]; then
    ls -1t "$DIR"/shramik-*.dump | tail -n +$((KEEP + 1)) | while read -r old; do
      rm -f "$old" && say "pruned $(basename "$old")"
    done
  fi
  return 0
}

if [ "${1:-}" = "--loop" ]; then
  while true; do
    one || true
    sleep "$EVERY"
  done
else
  one
fi
