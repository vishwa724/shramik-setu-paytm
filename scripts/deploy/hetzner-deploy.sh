#!/usr/bin/env bash
#
# Deploy the demo to the provisioned server.
#
#   DEMO_HOSTNAME=demo.example.in ACME_EMAIL=you@example.in \
#     ./scripts/deploy/hetzner-deploy.sh
#
# Safe to re-run: it redeploys in place. Secrets are generated once on the
# server and never regenerated, because rotating OTP_PEPPER between runs would
# invalidate every session mid-demo.
set -euo pipefail

# --no-tls deploys over plain HTTP against the server's IP, skipping Caddy and
# the certificate. It exists so the whole deployment can be rehearsed before
# DNS is in place: everything except TLS gets exercised, and when the record
# lands the only remaining step is the certificate.
NO_TLS=0
[ "${1:-}" = "--no-tls" ] && NO_TLS=1

PREFIX="${DEMO_PREFIX:-shramik-demo}"
KEY_FILE="${SSH_KEY_FILE:-$HOME/.ssh/${PREFIX}_ed25519}"
REMOTE_DIR="/opt/shramik"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

say()  { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# The demo hostname. Overridable, but defaulted so the command is copy-paste.
DEMO_HOSTNAME="${DEMO_HOSTNAME:-demo.example.in}"
[ "$NO_TLS" -eq 1 ] || : "${ACME_EMAIL:?set ACME_EMAIL for certificate expiry notices}"

command -v hcloud >/dev/null || die "hcloud CLI is not installed"
IP=$(hcloud server ip "$PREFIX" 2>/dev/null) || die "no server named $PREFIX — run hetzner-provision.sh first"
[ -f "$KEY_FILE" ] || die "missing ssh key $KEY_FILE"

remote() { ssh -o StrictHostKeyChecking=accept-new -i "$KEY_FILE" "root@$IP" "$@"; }

# ── DNS has to be right before TLS can be ───────────────────────────────────
# Let's Encrypt validates over HTTP against the name. If DNS is wrong, Caddy
# retries against a rate limit and the demo comes up without a certificate —
# so check first and say so plainly rather than letting it fail obscurely.
if [ "$NO_TLS" -eq 1 ]; then
  BASE_URL="http://$IP"
  COMPOSE="-f docker-compose.yml"
  COMPOSE_ABS="-f $REMOTE_DIR/docker-compose.yml"
  printf '\033[1;33m⚠\033[0m no-TLS rehearsal: plain HTTP on %s, no certificate.\n' "$IP"
  printf '  Synthetic data only. Re-run without --no-tls once DNS resolves.\n'
else
  BASE_URL="https://$DEMO_HOSTNAME"
  COMPOSE="-f docker-compose.yml -f docker-compose.prod.yml"
  COMPOSE_ABS="-f $REMOTE_DIR/docker-compose.yml -f $REMOTE_DIR/docker-compose.prod.yml"
say "checking DNS for $DEMO_HOSTNAME"
resolved=$(dig +short "$DEMO_HOSTNAME" A | tail -1)
if [ -z "$resolved" ]; then
  die "$DEMO_HOSTNAME does not resolve. Add an A record pointing at $IP and wait for it to propagate."
elif [ "$resolved" != "$IP" ]; then
  die "$DEMO_HOSTNAME resolves to $resolved, not $IP. Fix the A record before deploying."
fi
ok "DNS resolves to $IP"
fi

# ── host preparation ────────────────────────────────────────────────────────
say "preparing the host"
remote bash -s <<'PREP'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v docker >/dev/null; then
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg >/dev/null
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
    | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null
fi
# Unattended security updates. A demo box lives for weeks on the open
# internet and nobody is going to patch it by hand.
apt-get install -y -qq unattended-upgrades >/dev/null
mkdir -p /opt/shramik
PREP
ok "docker $(remote docker --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)"

# ── code ────────────────────────────────────────────────────────────────────
say "copying the repository"
tar --no-xattrs --exclude .git --exclude node_modules --exclude dist --exclude build \
    --exclude '.gradle' -czf - -C "$ROOT" . \
  | remote "tar -xzf - -C $REMOTE_DIR"
ok "code in place"

# ── secrets, generated once and kept ────────────────────────────────────────
say "ensuring secrets"
remote bash -s "$DEMO_HOSTNAME" "${ACME_EMAIL:-unset@example.invalid}" "$NO_TLS" <<'SECRETS'
set -euo pipefail
cd /opt/shramik
if [ ! -f .env ]; then
  {
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "JWT_SECRET=$(openssl rand -base64 48 | tr -d '\n')"
    echo "OTP_PEPPER=$(openssl rand -base64 48 | tr -d '\n')"
    # The demo block. Verification codes for 900000xxxx come back in the API
    # response because no carrier can deliver them until DLT registration
    # completes. Every other number is unaffected.
    echo "DEMO_LOGIN_PREFIX=900000"
  } > .env
  chmod 600 .env
  echo "generated"
else
  echo "reusing existing secrets"
fi
# Hostname and ACME email are safe to rewrite on every deploy.
sed -i '/^DEMO_HOSTNAME=/d;/^ACME_EMAIL=/d' .env
echo "DEMO_HOSTNAME=$1" >> .env
echo "ACME_EMAIL=$2" >> .env
# Without Caddy the dashboard is the front door, so it takes port 80.
sed -i '/^DASHBOARD_PORT=/d' .env
[ "$3" = "1" ] && echo "DASHBOARD_PORT=80" >> .env || echo "DASHBOARD_PORT=8080" >> .env
SECRETS
ok "secrets ready (regenerating them would sign everyone out mid-demo)"

# ── bring it up ─────────────────────────────────────────────────────────────
say "building and starting"
remote "cd $REMOTE_DIR && docker compose $COMPOSE up -d --build" >/dev/null
ok "stack started"

say "waiting for the certificate and a healthy stack"
for i in $(seq 1 90); do
  if curl -sf -m 5 "$BASE_URL/health" 2>/dev/null | grep -q '"database":"up"'; then
    ok "healthy after ${i}s at $BASE_URL"; break
  fi
  sleep 3
  [ "$i" -eq 90 ] && die "did not become healthy. Check: ssh -i $KEY_FILE root@$IP 'cd $REMOTE_DIR && docker compose logs --tail 80'"
done

# ── data ────────────────────────────────────────────────────────────────────
say "loading reference and demo data"
remote "COMPOSE_REMOTE='$COMPOSE' bash -s" <<'SEED'
set -euo pipefail
cd /opt/shramik
. ./.env
run_sql() {
  docker compose $COMPOSE_REMOTE exec -T db \
    psql -v ON_ERROR_STOP=1 -q -U "${POSTGRES_USER:-shramik}" -d "${POSTGRES_DB:-shramik}" < "$1"
}
# The scenario cannot be loaded twice: consent records and ledger entries are
# undeletable by design, so a second load is a foreign-key error, not a
# refresh. Redeploys are frequent; skipping is the correct behaviour.
already=$(docker compose $COMPOSE_REMOTE exec -T db psql -tAq \
  -U "${POSTGRES_USER:-shramik}" -d "${POSTGRES_DB:-shramik}" \
  -c "SELECT count(*) FROM organisation WHERE id = '11111111-0000-0000-0000-000000000001'" \
  2>/dev/null | tr -d '[:space:]' || echo 0)
if [ "${already:-0}" != "0" ]; then
  echo "  demo scenario already present — skipping"
else
  run_sql db/seed/001_minimum_wage_rates.sql
  for f in db/seed/demo/*.sql; do echo "  -> $f"; run_sql "$f"; done
fi
SEED
ok "demo scenario loaded"

# ── prove it ────────────────────────────────────────────────────────────────
say "smoke testing every role against the live URL"
API="$BASE_URL" \
DEMO_PSQL="ssh -o StrictHostKeyChecking=accept-new -i $KEY_FILE root@$IP docker compose $COMPOSE_ABS --project-directory $REMOTE_DIR exec -T db psql -U shramik -d shramik" \
  "$ROOT/scripts/demo-smoke.sh" || die "the stack is up but the smoke test failed"

printf '\n'
printf '%.0s─' {1..64}; printf '\n'
ok "deployed"
printf '  %s\n\n' "$BASE_URL"
printf 'Logins — all synthetic, code returned on screen:\n'
printf '  9000000203  compliance manager (Arun Bhatia)\n'
printf '  9000000204  contractor admin (Rajesh Gupta)\n'
printf '  9000000201  IT administrator\n'
printf '  9000000001  supervisor (Ramesh Kumar)\n'
printf '  9000000010  worker (Shyam Ram)\n\n'
printf 'Destroy it when the demo is over:\n'
printf '  ./scripts/deploy/hetzner-destroy.sh\n\n'
