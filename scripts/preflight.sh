#!/usr/bin/env bash
#
# Go-live preflight.
#
#   ./scripts/preflight.sh          check, report, exit non-zero on any blocker
#   ./scripts/preflight.sh --warn   report but always exit 0
#
# Answers one question: is it safe to put a real worker on this system?
#
# Every check here corresponds to a way the platform can appear to work while
# quietly doing harm — a wage floor made of invented numbers, an OTP the
# carrier silently drops, a tamper-evident ledger nobody verifies. None of
# these announce themselves, which is exactly why they need a gate.
#
# This does NOT check the four legal gates in docs/DEPLOYMENT.md. A script
# cannot tell you whether counsel has opined on co-employment.
set -uo pipefail

DB_URL="${DATABASE_URL:-postgres://localhost:5432/${SHRAMIK_DB:-shramik_dev}}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WARN_ONLY=0
[[ "${1:-}" == "--warn" ]] && WARN_ONLY=1

BLOCKERS=0
WARNINGS=0

pass()  { printf '  \033[1;32m✓\033[0m %s\n' "$*"; }
block() { printf '  \033[1;31m✗ BLOCKER\033[0m %s\n' "$*"; BLOCKERS=$((BLOCKERS + 1)); }
warn()  { printf '  \033[1;33m⚠\033[0m %s\n' "$*"; WARNINGS=$((WARNINGS + 1)); }
head_() { printf '\n\033[1m%s\033[0m\n' "$*"; }

q() { psql "$DB_URL" -tAc "$1" 2>/dev/null || echo "QUERY_FAILED"; }

printf '\033[1mShramik Setu — go-live preflight\033[0m\n'
printf 'database: %s\n' "${DB_URL%%\?*}"

# ─────────────────────────── database reachable ───────────────────────────
head_ "Database"
if [[ "$(q 'SELECT 1')" != "1" ]]; then
  block "cannot reach the database — nothing else could be checked"
  printf '\n%s\n' "Aborting."
  exit 1
fi
pass "reachable"

PENDING="$("$ROOT/scripts/migrate.sh" status 2>/dev/null | grep -c ' pending ' || true)"
if [[ "${PENDING:-0}" -gt 0 ]]; then
  block "$PENDING migration(s) not applied — run scripts/migrate.sh up"
else
  pass "schema up to date"
fi

# ───────────────────────────── minimum wages ──────────────────────────────
# The floor check is a hard block on wage entry. Fed placeholder numbers it
# blocks lawful work and permits underpayment, and the register attests to it.
head_ "Minimum wage rates"
PLACEHOLDERS="$(q "SELECT count(*) FROM minimum_wage_rate
                    WHERE notification_ref LIKE 'PLACEHOLDER%'
                      AND effective_from <= CURRENT_DATE")"
if [[ "$PLACEHOLDERS" == "0" ]]; then
  pass "no placeholder rates in force"
else
  block "$PLACEHOLDERS rate(s) in force still say PLACEHOLDER-VERIFY-BEFORE-USE"
  printf '            see docs/MINIMUM_WAGE_VERIFICATION.md\n'
fi

UNCITED="$(q "SELECT count(*) FROM minimum_wage_rate
               WHERE effective_from <= CURRENT_DATE AND source_url IS NULL")"
if [[ "$UNCITED" == "0" ]]; then
  pass "every rate in force cites a source"
else
  warn "$UNCITED rate(s) in force have no source_url — an inspector will ask"
fi

# Rates go stale twice a year with the VDA, and a stale rate does not error.
STALE="$(q "SELECT count(*) FROM minimum_wage_rate
              WHERE effective_from < CURRENT_DATE - INTERVAL '8 months'
                AND notification_ref NOT LIKE 'PLACEHOLDER%'")"
if [[ "${STALE:-0}" != "0" && "$STALE" != "QUERY_FAILED" ]]; then
  warn "$STALE rate(s) are over 8 months old — VDA is revised twice yearly"
fi

# ──────────────────────────── OTP deliverability ──────────────────────────
# An unregistered DLT template is dropped by the carrier without an error,
# which looks exactly like a worker who never adopted the app.
head_ "OTP delivery"
UNREG="$(grep -c "DLT_PLACEHOLDER" "$ROOT/services/core/src/delivery/templates.ts" 2>/dev/null || echo 0)"
if [[ "$UNREG" == "0" ]]; then
  pass "all DLT templates registered"
else
  block "$UNREG DLT template id(s) still placeholders — no worker can log in"
  printf '            see docs/DLT_REGISTRATION_PACK.md\n'
fi

if [[ -n "${MSG91_AUTH_KEY:-}" && -n "${MSG91_SENDER_ID:-}" ]]; then
  pass "SMS provider configured"
else
  block "MSG91_AUTH_KEY / MSG91_SENDER_ID not set — no SMS will be sent"
fi

if [[ -n "${EXOTEL_API_KEY:-}" ]]; then
  pass "voice provider configured"
else
  # Not a warning. For Bhojpuri and Maithili speakers voice is the FIRST
  # channel, not a fallback — many cannot read an SMS in any script.
  block "EXOTEL_API_KEY not set — voice is the only channel that works for a large share of this workforce"
fi

# ───────────────────────────────── secrets ────────────────────────────────
head_ "Secrets"
for v in JWT_SECRET OTP_PEPPER; do
  val="${!v:-}"
  if [[ -z "$val" ]]; then
    block "$v is not set — the service will refuse to boot"
  elif [[ ${#val} -lt 32 ]]; then
    block "$v is only ${#val} characters — use at least 32 (openssl rand -base64 48)"
  else
    pass "$v set (${#val} chars)"
  fi
done

if [[ -n "${JWT_SECRET:-}" && "${JWT_SECRET:-}" == "${OTP_PEPPER:-}" ]]; then
  block "JWT_SECRET and OTP_PEPPER are the same value — one compromise breaks both"
fi

if [[ -n "${ALERT_WEBHOOK:-}" ]]; then
  pass "ALERT_WEBHOOK set"
else
  warn "ALERT_WEBHOOK not set — a broken ledger chain would alert nobody"
fi

# ─────────────────────────────── the ledger ───────────────────────────────
head_ "Ledger"
BROKEN="$(q 'SELECT count(*) FROM verify_ledger_chain()')"
if [[ "$BROKEN" == "0" ]]; then
  ENTRIES="$(q 'SELECT count(*) FROM ledger_entry')"
  pass "hash chain intact ($ENTRIES entries)"
elif [[ "$BROKEN" == "QUERY_FAILED" ]]; then
  block "could not verify the ledger chain"
else
  block "$BROKEN broken link(s) in the ledger hash chain — STOP, do not deploy"
fi

# The rules are what make the ledger append-only. Without them it is an
# ordinary table with a hash column, which proves nothing.
RULES="$(q "SELECT count(*) FROM pg_rules
             WHERE tablename = 'ledger_entry'
               AND rulename IN ('ledger_no_update','ledger_no_delete')")"
if [[ "$RULES" == "2" ]]; then
  pass "append-only rules present"
else
  block "ledger UPDATE/DELETE rules missing — history can be rewritten"
fi

# ────────────────────────────── environment ───────────────────────────────
head_ "Environment"
if [[ "${NODE_ENV:-}" == "production" ]]; then
  pass "NODE_ENV=production"
else
  warn "NODE_ENV is '${NODE_ENV:-unset}' — the console OTP provider only refuses to run in production"
fi

case "${DB_URL}" in
  *_dev*|*_test*|*_local*)
    warn "database name looks like a development database" ;;
esac

# ──────────────────────────────── verdict ─────────────────────────────────
printf '\n'
printf '%.0s─' {1..70}; printf '\n'
if [[ $BLOCKERS -eq 0 && $WARNINGS -eq 0 ]]; then
  printf '\033[1;32m✓ preflight clean\033[0m\n'
elif [[ $BLOCKERS -eq 0 ]]; then
  printf '\033[1;33m⚠ %s warning(s), no blockers\033[0m\n' "$WARNINGS"
else
  printf '\033[1;31m✗ %s blocker(s), %s warning(s)\033[0m\n' "$BLOCKERS" "$WARNINGS"
fi

# The legal gates cannot be checked by a script, so they are always printed.
printf '\nNot checked here — see docs/DEPLOYMENT.md:\n'
printf '  · employment counsel opinion on co-employment\n'
printf '  · payments structure sign-off (the platform must never hold funds)\n'
printf '  · DPDP consent notice reviewed in every language offered\n'
printf '  · a real supervisor has marked a real gang on a real site\n\n'

[[ $WARN_ONLY -eq 1 ]] && exit 0
[[ $BLOCKERS -gt 0 ]] && exit 1
exit 0
