#!/usr/bin/env bash
#
# Bring up the demo from nothing.
#
#   ./scripts/demo.sh reset    rebuild the demo database from scratch
#   ./scripts/demo.sh seed     (re)load the demo scenario only
#   ./scripts/demo.sh api      run the API in the foreground
#   ./scripts/demo.sh smoke    log in as every role and check its data
#   ./scripts/demo.sh unlock   clear OTP rate limits for the demo mobiles
#
# The demo database is separate from shramik_dev on purpose: a rehearsal must
# never depend on whatever state development left behind.
set -euo pipefail

DB="${DEMO_DB:-shramik_demo}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export DATABASE_URL="${DATABASE_URL:-postgres://localhost:5432/$DB}"

say() { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()  { printf '\033[1;32m✓\033[0m %s\n' "$*"; }

# Evidence tables cannot be cleared (see db/seed/demo/001_scenario.sql), so
# loading the scenario twice is a foreign-key error rather than a refresh.
# Skip when it is already there; `reset` is the way to rebuild.
demo_present() {
  [ "$(psql "$DATABASE_URL" -tAc "SELECT count(*) FROM organisation WHERE id = '11111111-0000-0000-0000-000000000001'" 2>/dev/null || echo 0)" != "0" ]
}

seed() {
  if demo_present; then
    ok "demo scenario already loaded — run \`reset\` to rebuild it"
    return 0
  fi
  say "loading reference data"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/seed/001_minimum_wage_rates.sql"
  for f in "$ROOT"/db/seed/demo/*.sql; do
    say "$(basename "$f")"
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$f"
  done
  ok "demo scenario loaded"
}

case "${1:-reset}" in
  reset)
    case "$DB" in
      *_demo|*_dev|*_local) ;;
      *) echo "REFUSING: \"$DB\" is not a *_demo database." >&2; exit 1 ;;
    esac
    say "recreating $DB"
    dropdb --if-exists "$DB"; createdb "$DB"
    say "migrating"
    "$ROOT/scripts/migrate.sh" up
    seed
    ok "ready — run: ./scripts/demo.sh api"
    ;;
  seed)  seed ;;
  api)
    cd "$ROOT/services/core"
    # Rebuild when any source is newer than the build, not merely when the
    # build is missing. A stale dist serves yesterday's API and answers 404 for
    # routes that exist in the repository — which reads as a broken feature
    # rather than a stale build, and is the worst possible thing to discover
    # in the room.
    if [ ! -f dist/main.js ] || [ -n "$(find src package.json tsconfig*.json \
         -newer dist/main.js 2>/dev/null | head -1)" ]; then
      say "building (sources are newer than dist)"
      npm run build
    fi
    export NODE_ENV=development PORT="${PORT:-3000}"
    : "${JWT_SECRET:?set JWT_SECRET}"; : "${OTP_PEPPER:?set OTP_PEPPER}"
    exec node dist/main.js
    ;;
  unlock)
    # OTP rate limits are counted from otp_challenge rows. Three code requests
    # per mobile in fifteen minutes is right for a real worker and wrong for a
    # rehearsal, where you will log in and out repeatedly. This clears the
    # counter for the demo block ONLY — production behaviour is untouched,
    # because the limits themselves are not being changed.
    n=$(psql "$DATABASE_URL" -tAc \
      "WITH d AS (DELETE FROM otp_challenge WHERE mobile LIKE '900000%' RETURNING 1)
       SELECT count(*) FROM d")
    ok "cleared $n OTP challenge(s) for demo mobiles"
    ;;
  smoke) exec "$ROOT/scripts/demo-smoke.sh" ;;
  *) sed -n '3,9p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
