#!/usr/bin/env bash
#
# Provision a shared dev database for Shramik Setu OS on a remote host.
#
#   ./scripts/provision_remote.sh user@host [--port 22] [--db shramik_dev] [--dry-run]
#
# Idempotent: safe to re-run. Creates the database only if absent, applies
# migrations, loads seed data, and runs the 32-invariant suite.
#
# ─────────────────────────────────────────────────────────────────────────
#  DO NOT RUN THIS AGAINST A HOST THAT MATTERS.
#
#  It installs and enables a PostgreSQL service. Do not point it at the
#  Hetzner Helsinki standby for the trading bots — that host is a passive
#  disaster-recovery target whose own runbook says it must never be
#  restarted. Use a dedicated box.
#
#  The script refuses to continue if it detects a trading deployment on the
#  target. Override with --force only if you are certain.
# ─────────────────────────────────────────────────────────────────────────
set -euo pipefail

TARGET=""; PORT=22; DB="shramik_dev"; DRY=0; FORCE=0
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)    PORT="$2"; shift 2 ;;
    --db)      DB="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --force)   FORCE=1; shift ;;
    -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *)         TARGET="$1"; shift ;;
  esac
done

[[ -n "$TARGET" ]] || { echo "usage: $0 user@host [--port N] [--db NAME] [--dry-run]" >&2; exit 2; }

SSH=(ssh -p "$PORT" -o BatchMode=yes -o ConnectTimeout=10 "$TARGET")
say() { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# ── 1. reachability ──────────────────────────────────────────────────────
say "Checking $TARGET:$PORT ..."
"${SSH[@]}" true 2>/dev/null || die "cannot reach $TARGET over SSH (need key-based auth)"
OS="$("${SSH[@]}" '. /etc/os-release 2>/dev/null && echo "$ID $VERSION_ID" || uname -s')"
say "Remote OS: $OS"

# ── 2. refuse to touch a trading host ────────────────────────────────────
say "Checking the host is not part of the trading system ..."
RISK="$("${SSH[@]}" bash -s <<'EOS'
found=""
for p in /opt/options-trading-bot* /srv/options-trading-bot* ~/options-trading-bot* \
         /opt/crypto-trading-bot ~/crypto-trading-bot; do
  [ -e "$p" ] && found="$found $p"
done
systemctl list-units --type=service --no-legend 2>/dev/null \
  | grep -iE 'trading|zerodha|kotak|mcx' | awk '{print "svc:"$1}' | tr '\n' ' '
echo "$found"
EOS
)"
if [[ -n "${RISK// /}" ]]; then
  echo
  printf '\033[1;33m⚠  This host appears to run or stand by for the trading system:\033[0m\n'
  printf '   %s\n\n' "$RISK"
  echo "   Installing PostgreSQL here starts a new service on a host that may be"
  echo "   a disaster-recovery target for live trading. Use a dedicated box."
  echo
  [[ $FORCE -eq 1 ]] || die "refusing to continue (pass --force to override)"
  printf '\033[1;33m   --force given; continuing against explicit instruction.\033[0m\n\n'
fi

if [[ $DRY -eq 1 ]]; then
  say "Dry run — stopping before any change."
  exit 0
fi

# ── 3. PostgreSQL ────────────────────────────────────────────────────────
say "Ensuring PostgreSQL is present ..."
"${SSH[@]}" bash -s <<'EOS'
set -euo pipefail
if command -v psql >/dev/null 2>&1; then
  echo "  already installed: $(psql --version)"
else
  echo "  installing ..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -qq
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql postgresql-contrib
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y -q postgresql-server postgresql-contrib
    sudo postgresql-setup --initdb 2>/dev/null || true
  else
    echo "unsupported package manager" >&2; exit 1
  fi
  sudo systemctl enable --now postgresql
fi
EOS

# ── 4. database and role ─────────────────────────────────────────────────
say "Ensuring database '$DB' exists ..."
"${SSH[@]}" "sudo -u postgres psql -tAc \"SELECT 1 FROM pg_database WHERE datname='$DB'\" \
  | grep -q 1 || sudo -u postgres createdb '$DB'"

# ── 5. migrations, seed, tests ───────────────────────────────────────────
run_remote_sql() {
  local file="$1" label="$2"
  printf '  → %s\n' "$label"
  # shellcheck disable=SC2029
  "${SSH[@]}" "sudo -u postgres psql -v ON_ERROR_STOP=1 --quiet -d '$DB' -f -" < "$file" >/dev/null
}

say "Applying migrations ..."
for f in "$ROOT"/db/migrations/*.sql; do run_remote_sql "$f" "$(basename "$f")"; done

say "Loading seed data ..."
for f in "$ROOT"/db/seed/*.sql; do run_remote_sql "$f" "$(basename "$f")"; done

say "Running the invariant suite ..."
"${SSH[@]}" "sudo -u postgres psql -v ON_ERROR_STOP=1 --quiet -d '$DB' -f -" \
  < "$ROOT/db/test/001_invariants.sql" | tail -25

echo
say "Done. Database '$DB' is ready on $TARGET."
echo
printf '\033[1;33m⚠  Seeded minimum-wage rates are PLACEHOLDERS.\033[0m\n'
echo "   Replace every row in db/seed/001_minimum_wage_rates.sql with current"
echo "   notified rates and real notification references before any pilot."
