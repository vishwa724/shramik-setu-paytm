#!/usr/bin/env bash
#
# Deploy the Paytm prototype beside the original demo on the shramik-demo box.
#
#   ./scripts/deploy/paytm-deploy.sh
#
# - Code goes to /opt/shramik-paytm; the stack is compose project shramik-paytm,
#   with its own database. The original demo in /opt/shramik is not touched,
#   except that its Caddy gains one site block and joins this stack's network.
# - Database and signing secrets are generated once on the server and kept.
# - The Anthropic and Sarvam keys are read from OpenCode's local store and sent
#   over ssh stdin into the server's .env (mode 600). They are never printed.
# - Redeploying the original demo rewrites its Caddyfile: run this again after.
set -euo pipefail

PREFIX="${DEMO_PREFIX:-shramik-demo}"
KEY_FILE="${SSH_KEY_FILE:-$HOME/.ssh/${PREFIX}_ed25519}"
REMOTE_DIR=/opt/shramik-paytm
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
say() { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()  { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

IP=$(hcloud server ip "$PREFIX") || die "no server named $PREFIX"
HOST="paytm-${IP//./-}.sslip.io"
remote() { ssh -o StrictHostKeyChecking=accept-new -i "$KEY_FILE" "root@$IP" "$@"; }

say "copying the repository to $REMOTE_DIR"
remote "mkdir -p $REMOTE_DIR"
tar --no-xattrs --exclude .git --exclude node_modules --exclude dist --exclude build \
    --exclude .venv --exclude .scout --exclude '.env' --exclude '.env.*' --exclude __pycache__ \
    --exclude pmo-deck -czf - -C "$ROOT" . | remote "tar -xzf - -C $REMOTE_DIR"
ok "code in place"

say "secrets"
remote bash -s <<'SECRETS'
set -euo pipefail
cd /opt/shramik-paytm
if [ ! -f .env ]; then
  umask 077
  { echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "JWT_SECRET=$(openssl rand -base64 48 | tr -d '\n')"
    echo "OTP_PEPPER=$(openssl rand -base64 48 | tr -d '\n')"; } > .env
fi
chmod 600 .env
SECRETS
if [ "${PUSH_KEYS:-0}" = "1" ]; then
  db="$HOME/.local/share/opencode/opencode.db"
  k() { sqlite3 -readonly "$db" "select value from credential where active=1 and integration_id='$1' limit 1;" | jq -r '.key // empty'; }
  { printf '%s\n' "$(k anthropic)"; printf '%s\n' "$(k sarvam)"; } | remote bash -c '
    set -euo pipefail; cd /opt/shramik-paytm
    IFS= read -r a; IFS= read -r s
    [ -n "$a" ] && [ -n "$s" ] || { echo "missing provider key" >&2; exit 1; }
    sed -i "/^ANTHROPIC_API_KEY=/d;/^SARVAM_API_KEY=/d" .env
    printf "ANTHROPIC_API_KEY=%s\nSARVAM_API_KEY=%s\n" "$a" "$s" >> .env'
  ok "secrets and provider keys in place (not printed)"
else
  ok "secrets in place; provider keys NOT sent (PUSH_KEYS=1 sends them). Without them the voice assistant is off."
fi

say "building and starting (first build takes a few minutes)"
remote "cd $REMOTE_DIR && docker compose -f docker-compose.paytm.yml up -d --build" >/dev/null
ok "stack started"

say "demo data"
remote bash -s <<'SEED'
set -euo pipefail
cd /opt/shramik-paytm
C="docker compose -f docker-compose.paytm.yml"
for i in $(seq 1 60); do $C exec -T db pg_isready -U shramik -d shramik </dev/null >/dev/null 2>&1 && break; sleep 2; done
# Every command here gets </dev/null: this script arrives on stdin, and a
# command that reads stdin would swallow the rest of it.
# Wait for migrations to finish before seeding.
for i in $(seq 1 90); do
  st=$($C ps -a migrate --format '{{.State}} {{.ExitCode}}' </dev/null 2>/dev/null || true)
  case "$st" in "exited 0") break;; "exited "*) echo "migrations failed: $st" >&2; exit 1;; esac; sleep 2
done
have=$($C exec -T db psql -tAq -U shramik -d shramik -c "SELECT count(*) FROM worker" </dev/null | tr -d '[:space:]')
if [ "$have" = "0" ]; then
  for f in db/seed/001_minimum_wage_rates.sql db/seed/demo/*.sql; do
    echo "  -> $f"; $C exec -T db psql -v ON_ERROR_STOP=1 -q -U shramik -d shramik < "$f"
  done
else echo "  scenario already present, skipping"; fi
SEED
ok "demo data loaded"

say "routing https://$HOST through the existing Caddy"
remote bash -s "$HOST" <<'CADDY'
set -euo pipefail
H="$1"; F=/opt/shramik/deploy/Caddyfile
docker network connect shramik-paytm_default shramik-setu-caddy-1 2>/dev/null || true
if ! grep -q "^$H " "$F"; then
  # Append (not sed -i): the file is bind-mounted, and a new inode would not be seen.
  cat >> "$F" <<BLOCK

# Paytm prototype (second stack, /opt/shramik-paytm). Added by paytm-deploy.sh.
$H {
	encode zstd gzip
	header {
		X-Demo-Environment "synthetic data only"
		Strict-Transport-Security "max-age=31536000"
		-Server
	}
	handle /phone* {
		reverse_proxy paytm-api:3000
	}
	handle {
		reverse_proxy paytm-web:80
	}
}
BLOCK
fi
docker exec shramik-setu-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
CADDY
ok "caddy reloaded"

say "waiting for a healthy stack and a certificate"
for i in $(seq 1 60); do
  curl -sf -m 5 "https://$HOST/health" | grep -q '"database":"up"' && { ok "healthy at https://$HOST"; break; }
  sleep 3; [ "$i" -eq 60 ] && die "not healthy yet: ssh in and check docker compose logs"
done
printf '\n  Dashboard: https://%s   (admin 9000000201)\n  Phone:     https://%s/phone/   (worker 9000000010)\n' "$HOST" "$HOST"
