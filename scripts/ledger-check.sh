#!/usr/bin/env bash
#
# Nightly ledger hash-chain verification.
#
#   ./scripts/ledger-check.sh          check once, exit non-zero on a break
#   ./scripts/ledger-check.sh --loop   check every 24h (container mode)
#
# The hash chain is only worth having if somebody checks it. A break means
# either a bug or that someone edited history — both are severity-one, and
# neither announces itself.
set -euo pipefail

DB_URL="${DATABASE_URL:-postgres://localhost:5432/${SHRAMIK_DB:-shramik_dev}}"
WEBHOOK="${ALERT_WEBHOOK:-}"

check_once() {
  local broken entries
  broken="$(psql "$DB_URL" -tAc 'SELECT count(*) FROM verify_ledger_chain()')"
  entries="$(psql "$DB_URL" -tAc 'SELECT count(*) FROM ledger_entry')"
  local stamp; stamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  if [[ "$broken" -eq 0 ]]; then
    echo "$stamp ledger-check OK — $entries entries, chain intact"
    return 0
  fi

  local msg="LEDGER CHAIN BROKEN: $broken link(s) across $entries entries at $stamp. \
The wage ledger's tamper evidence has failed. Do not deploy. Investigate before \
any payout run."
  echo "$stamp $msg" >&2

  if [[ -n "$WEBHOOK" ]]; then
    curl -fsS -X POST "$WEBHOOK" \
      -H 'Content-Type: application/json' \
      -d "$(printf '{"text":"%s"}' "$msg")" >/dev/null || \
      echo "$stamp could not reach ALERT_WEBHOOK" >&2
  else
    echo "$stamp no ALERT_WEBHOOK configured — this alert reached nobody" >&2
  fi
  return 1
}

purge_expired() {
  # Retention. OTP challenges and dead refresh tokens are not evidence.
  psql "$DB_URL" -tAc 'SELECT * FROM purge_expired_auth()' >/dev/null 2>&1 || true
  psql "$DB_URL" -tAc 'SELECT purge_expired_idempotency_keys()' >/dev/null 2>&1 || true
}

if [[ "${1:-}" == "--loop" ]]; then
  while true; do
    check_once || true   # keep the loop alive; the alert has already fired
    purge_expired
    sleep 86400
  done
else
  purge_expired
  check_once
fi
