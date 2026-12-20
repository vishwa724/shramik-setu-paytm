#!/usr/bin/env bash
#
# Forward-only migration runner.
#
#   ./scripts/migrate.sh up       apply anything not yet applied
#   ./scripts/migrate.sh status   show what is applied and what is pending
#   ./scripts/migrate.sh verify   check applied migrations still match on disk
#
# Safe to run against production. It NEVER drops anything, never re-runs an
# applied migration, and applies each migration together with its bookkeeping
# row in ONE transaction — so a migration and the record that it ran either
# both land or neither does.
#
# Use this, not `db.sh reset`, anywhere that holds real data. `db.sh reset`
# drops the database and exists only for local development and CI.
set -euo pipefail

DB_URL="${DATABASE_URL:-postgres://localhost:5432/${SHRAMIK_DB:-shramik_dev}}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$ROOT/db/migrations"

psql_do() { psql "$DB_URL" -v ON_ERROR_STOP=1 --quiet "$@"; }

# `date +%s%3N` is a GNU extension; BSD date on macOS returns the format
# string verbatim. Use the database clock instead — portable, and it measures
# the thing we actually care about.
now_ms() { psql "$DB_URL" -tAc "SELECT (extract(epoch from clock_timestamp())*1000)::bigint"; }
say()  { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m⚠\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

checksum() { shasum -a 256 "$1" 2>/dev/null | cut -d' ' -f1 || sha256sum "$1" | cut -d' ' -f1; }

ensure_table() {
  psql_do <<'SQL' >/dev/null
CREATE TABLE IF NOT EXISTS schema_migrations (
  version     text PRIMARY KEY,
  checksum    text NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  applied_by  text NOT NULL DEFAULT current_user,
  duration_ms integer
);
COMMENT ON TABLE schema_migrations IS
  'One row per applied migration. Written in the same transaction as the '
  'migration itself, so the two cannot diverge.';
SQL
}

applied_checksum() {
  psql "$DB_URL" -tAc \
    "SELECT checksum FROM schema_migrations WHERE version = '$1'" 2>/dev/null || true
}

cmd_status() {
  ensure_table
  local pending=0 applied=0
  printf '\n%-42s %-10s %s\n' "MIGRATION" "STATE" "NOTE"
  printf '%.0s─' {1..78}; printf '\n'
  for f in "$DIR"/*.sql; do
    local v; v="$(basename "$f" .sql)"
    local disk; disk="$(checksum "$f")"
    local db;   db="$(applied_checksum "$v")"
    if [[ -z "$db" ]]; then
      printf '%-42s %-10s %s\n' "$v" "pending" ""
      pending=$((pending + 1))
    elif [[ "$db" != "$disk" ]]; then
      printf '%-42s \033[1;31m%-10s\033[0m %s\n' "$v" "CHANGED" "edited after being applied"
      applied=$((applied + 1))
    else
      printf '%-42s %-10s %s\n' "$v" "applied" ""
      applied=$((applied + 1))
    fi
  done
  printf '\n%s applied, %s pending\n\n' "$applied" "$pending"
}

cmd_verify() {
  ensure_table
  local bad=0
  for f in "$DIR"/*.sql; do
    local v; v="$(basename "$f" .sql)"
    local db; db="$(applied_checksum "$v")"
    [[ -z "$db" ]] && continue
    if [[ "$db" != "$(checksum "$f")" ]]; then
      warn "$v was edited after being applied"
      bad=$((bad + 1))
    fi
  done
  # An edited migration means the database and the repository disagree about
  # what the schema is. Every future deploy inherits that divergence, so this
  # is worth failing a pipeline over.
  if [[ $bad -gt 0 ]]; then
    die "$bad applied migration(s) differ from the repository. Add a NEW migration instead of editing an applied one."
  fi
  ok "all applied migrations match the repository"
}

cmd_up() {
  ensure_table
  cmd_verify

  local count=0
  for f in "$DIR"/*.sql; do
    local v; v="$(basename "$f" .sql)"
    [[ -n "$(applied_checksum "$v")" ]] && continue

    say "applying $v"
    local sum; sum="$(checksum "$f")"
    local start; start=$(now_ms)

    # One transaction for the migration AND its bookkeeping row. The migration
    # files carry no BEGIN/COMMIT of their own precisely so this holds.
    {
      echo "BEGIN;"
      cat "$f"
      echo ";"
      echo "INSERT INTO schema_migrations (version, checksum) VALUES ('$v', '$sum');"
      echo "COMMIT;"
    } | psql "$DB_URL" -v ON_ERROR_STOP=1 --quiet \
      || die "$v failed — nothing from it was applied"

    local end; end=$(now_ms)
    psql "$DB_URL" -qtAc \
      "UPDATE schema_migrations SET duration_ms = $((end - start)) WHERE version = '$v'" >/dev/null
    count=$((count + 1))
  done

  if [[ $count -eq 0 ]]; then
    ok "already up to date"
  else
    ok "applied $count migration(s)"
  fi
}

case "${1:-up}" in
  up)     cmd_up ;;
  status) cmd_status ;;
  verify) cmd_verify ;;
  *)      sed -n '3,16p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
