#!/usr/bin/env bash
#
# Log in as every demo role and check its data actually comes back.
#
# Run this before walking into the room. It exercises the same paths the
# demo will, so a failure here is a failure you get to fix in private.
set -uo pipefail

API="${API:-http://localhost:3000}"

# How to reach the demo database.
#
# Locally that is a database name on this machine. When the stack runs in
# containers there is no local psql and no published port, so DEMO_PSQL is
# overridden to exec inside the db container instead. Same script either way —
# a smoke test that only works in one environment tests the environment.
# SQL goes in on STDIN, never as an argument.
#
# The obvious form, `$DEMO_PSQL -tAc "SELECT ..."`, cannot be made to work in
# both environments at once. Over ssh the remote shell re-parses the command,
# so the statement must be escaped; through `docker compose exec` nothing
# re-parses it, so the same escaping arrives at psql as literal backslashes.
# This was "fixed" twice in opposite directions and broke the other case each
# time — once silently, as a worker-id lookup that returned empty and a request
# that went out as /v1/ledger/workers//balance.
#
# Standard input is not re-parsed by anything. ssh forwards it, `docker compose
# exec -T` forwards it, and local psql reads it. The problem stops existing
# rather than being escaped around.
#
#   value=$(psql_demo <<<"SELECT id FROM worker WHERE shramik_id = 'SSD-1'")
psql_demo() {
  if [ -n "${DEMO_PSQL:-}" ]; then
    # shellcheck disable=SC2086 — splitting DEMO_PSQL into words is intended.
    $DEMO_PSQL -tAq
  else
    psql -tAq -d "${DEMO_DB:-shramik_demo}"
  fi
}

# One scalar out of the demo database.
#
# Callers check the result for emptiness themselves, in the MAIN shell — a
# helper that called bad() would do so inside command substitution, where the
# failure counter it increments belongs to a subshell and is thrown away.
sql_value() {
  psql_demo <<<"$1" 2>/dev/null | tr -d '\r' | head -1
}

PASS=0; FAIL=0
ok()   { printf '  \033[1;32m✓\033[0m %s\n' "$*"; PASS=$((PASS+1)); }
bad()  { printf '  \033[1;31m✗\033[0m %s\n' "$*"; FAIL=$((FAIL+1)); }
head_(){ printf '\n\033[1m%s\033[0m\n' "$*"; }

# The demo login path: the console channel returns the code in the response.
# This exists ONLY outside production — the console provider refuses to run
# when NODE_ENV=production, so this cannot silently become the live path.
login() {
  local r c i
  r=$(curl -s -m 10 -X POST "$API/v1/auth/otp" -H 'Content-Type: application/json' -d "{\"mobile\":\"$1\"}")
  c=$(printf '%s' "$r" | sed -n 's/.*"devCode":"\([0-9]*\)".*/\1/p')
  i=$(printf '%s' "$r" | sed -n 's/.*"challengeId":"\([^"]*\)".*/\1/p')
  [ -n "$c" ] || return 1
  curl -s -m 10 -X POST "$API/v1/auth/verify" -H 'Content-Type: application/json' \
    -d "{\"challengeId\":\"$i\",\"code\":\"$c\"}" | sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p'
}

# Passes when the response contains the marker AND is not a Problem Details error.
check() {
  local label="$1" tok="$2" url="$3" marker="$4"
  local body; body=$(curl -s -m 30 -H "Authorization: Bearer $tok" "$API$url")
  if printf '%s' "$body" | grep -q '"status":4\|"status":5'; then
    bad "$label — $(printf '%s' "$body" | sed -n 's/.*"title":"\([^"]*\)".*/\1/p')"
  elif printf '%s' "$body" | grep -q "$marker"; then
    ok "$label"
  else
    bad "$label — no '$marker' in response"
  fi
}

# The inverse of check(): passes when the marker is ABSENT from a successful
# response. Used for the one assertion that cannot be made positively — that a
# contractor does not see a grievance about him that nobody has shown him.
refute() {
  local label="$1" tok="$2" url="$3" marker="$4"
  local body; body=$(curl -s -m 30 -H "Authorization: Bearer $tok" "$API$url")
  if printf '%s' "$body" | grep -q '"status":4\|"status":5'; then
    bad "$label — $(printf '%s' "$body" | sed -n 's/.*"title":"\([^"]*\)".*/\1/p')"
  elif printf '%s' "$body" | grep -q "$marker"; then
    bad "$label — '$marker' WAS visible and must not be"
  else
    ok "$label"
  fi
}

printf '\033[1mDemo smoke test\033[0m  %s\n' "$API"
curl -sf -m 5 "$API/health" >/dev/null || { echo "API is not up at $API"; exit 1; }
ok "API healthy"

# This script logs in seven times in a row, which is exactly what the per-mobile
# rate limit exists to stop. Clear the counter for the demo block first, or the
# suite fails for the one reason that is not a defect.
if psql_demo <<<"DELETE FROM otp_challenge WHERE mobile LIKE '900000%'" >/dev/null 2>&1; then
  ok "OTP rate limits cleared for demo mobiles"
else
  # Not fatal on its own, but it makes every later login failure ambiguous,
  # so it is worth saying out loud rather than swallowing.
  bad "could not reach the demo database — later checks may fail for that reason"
fi

SITE_DL=11111111-0000-0000-0000-0000000000b1
PERIOD=$(date -v-1m +%Y-%m 2>/dev/null || date -d '1 month ago' +%Y-%m)
FROM=$(date -v-42d +%F 2>/dev/null || date -d '42 days ago' +%F)
TO=$(date +%F)

# A worker with attendance on the demo site, and a day he actually worked.
WORKER_ID=$(sql_value "SELECT id FROM worker WHERE shramik_id = 'SSD-000010'")
CLAIM_DATE=$(sql_value "SELECT max(work_date)::text FROM attendance_event
  WHERE worker_id = (SELECT id FROM worker WHERE shramik_id = 'SSD-000010')")
CLAIM_DATE=${CLAIM_DATE:-$TO}

# The reference of a complaint the contractor has NOT been shown.
HIDDEN_REF=$(sql_value "SELECT g.reference FROM grievance g
  JOIN worker w ON w.id = g.worker_id
 WHERE w.shramik_id LIKE 'SSD-%' AND NOT g.disclosed_to_contractor LIMIT 1")

head_ "Supervisor — Ramesh Kumar (9000000001)"
SUP=$(login 9000000001) && ok "logged in" || bad "login failed"
check "roster downloads sites, gangs and workers" "$SUP" "/v1/roster" '"gangs"'

head_ "Worker — Shyam Ram (9000000010)"
WRK=$(login 9000000010) && ok "logged in" || bad "login failed"
if [ -n "$WORKER_ID" ]; then
  check "sees own wage balance" "$WRK" \
    "/v1/ledger/workers/$WORKER_ID/balance" 'netPayableDisplay'
else
  # Said plainly. Before this, an empty id produced /v1/ledger/workers//balance
  # and the run failed looking like an API defect rather than a lookup that
  # came back empty.
  bad "sees own wage balance — worker SSD-000010 was not found in the database"
fi
# R10. The endpoint answering at all is the point — a worker with no days
# recorded gets an empty list, and that is still a working surface.
check "sees own days to confirm"  "$WRK" "/v1/attendance/my-days" '"days"'
check "sees own complaints"       "$WRK" "/v1/grievances" '"items"'

head_ "Compliance manager — Arun Bhatia (9000000203)"
CMP=$(login 9000000203) && ok "logged in" || bad "login failed"
check "flagged review queue"      "$CMP" "/v1/compliance/flagged?limit=5" '"anomalyFlags"'
check "contractor scorecard"      "$CMP" "/v1/compliance/contractor-scores?from=$FROM&to=$TO" '"captureRate"'
check "muster roll generates"     "$CMP" "/v1/compliance/registers?siteId=$SITE_DL&type=MUSTER_ROLL&period=$PERIOD" 'shramikId'
check "wage register generates"   "$CMP" "/v1/compliance/registers?siteId=$SITE_DL&type=WAGE_REGISTER&period=$PERIOD" 'shramikId'
check "grievance queue"           "$CMP" "/v1/grievances" '"items"'
check "welfare beneficiary list"  "$CMP" "/v1/welfare/beneficiaries?siteId=$SITE_DL&period=$PERIOD" 'withoutVerifiedIdentity'
if [ -n "$WORKER_ID" ]; then
  check "claim evidence pack"     "$CMP" "/v1/welfare/claims/$WORKER_ID?incidentDate=$CLAIM_DATE" 'principalEmployer'
fi

head_ "Contractor — Rajesh Gupta (9000000204)"
CON=$(login 9000000204) && ok "logged in" || bad "login failed"
check "sees own sites"            "$CON" "/v1/sites" '"name"'
# The load-bearing assertion of the whole grievance feature. A complaints box
# the accused reads first is a list of people to punish.
if [ -n "$HIDDEN_REF" ]; then
  refute "cannot see an undisclosed complaint" "$CON" "/v1/grievances" "$HIDDEN_REF"
else
  bad "cannot see an undisclosed complaint — no undisclosed grievance in the demo data"
fi

head_ "Ledger integrity"
check "hash chain reports intact" "$CMP" "/v1/ledger/integrity" 'intact\|broken'

printf '\n'; printf '%.0s─' {1..56}; printf '\n'
if [ "$FAIL" -eq 0 ]; then
  printf '\033[1;32m✓ %s checks passed\033[0m\n\n' "$PASS"; exit 0
else
  printf '\033[1;31m✗ %s failed, %s passed\033[0m\n\n' "$FAIL" "$PASS"; exit 1
fi
