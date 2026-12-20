#!/usr/bin/env bash
# Database lifecycle helper.
#   ./scripts/db.sh reset    DROP and recreate. Local development and CI ONLY.
#   ./scripts/db.sh migrate  run migrations against the existing database
#   ./scripts/db.sh seed     load reference + demo data
#   ./scripts/db.sh test     run the invariant suite
#   ./scripts/db.sh verify   verify the ledger hash chain
set -euo pipefail

DB="${SHRAMIK_DB:-shramik_dev}"
PSQL_ARGS=(-v ON_ERROR_STOP=1 --quiet)
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

run_sql_dir() {
  for f in "$ROOT"/db/"$1"/*.sql; do
    [ -e "$f" ] || continue
    printf '  → %s\n' "$(basename "$f")"
    psql "${PSQL_ARGS[@]}" -d "$DB" -f "$f" >/dev/null
  done
}

case "${1:-}" in
  reset)
    # Destructive. Guarded so it can never be aimed at something real; use
    # scripts/migrate.sh for anything holding data.
    case "$DB" in
      *_dev|*_test|*_local) ;;
      *) echo "REFUSING: \"$DB\" is not a *_dev / *_test / *_local database." >&2
         echo "Use scripts/migrate.sh to migrate a database that holds data." >&2
         exit 1 ;;
    esac
    echo "Dropping and recreating $DB ..."
    dropdb --if-exists "$DB"
    createdb "$DB"
    echo "Running migrations:"
    DATABASE_URL="postgres://localhost:5432/$DB" "$ROOT/scripts/migrate.sh" up
    ;;
  migrate)
    # One code path, so local and production cannot drift.
    DATABASE_URL="${DATABASE_URL:-postgres://localhost:5432/$DB}" "$ROOT/scripts/migrate.sh" up
    ;;
  status)
    DATABASE_URL="${DATABASE_URL:-postgres://localhost:5432/$DB}" "$ROOT/scripts/migrate.sh" status
    ;;
  seed)
    echo "Seeding $DB:"
    run_sql_dir seed
    echo "✓ seeded"
    ;;
  test)
    echo "Running invariant suite against $DB:"
    for f in "$ROOT"/db/test/*.sql; do
      [ -e "$f" ] || continue
      psql "${PSQL_ARGS[@]}" -d "$DB" -f "$f"
    done
    ;;
  verify)
    psql "${PSQL_ARGS[@]}" -d "$DB" -c \
      "SELECT count(*) AS broken_links FROM verify_ledger_chain();"
    ;;
  psql)
    exec psql -d "$DB"
    ;;
  *)
    sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
