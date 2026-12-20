#!/usr/bin/env bash
#
# Destroy the demo server and stop the meter.
#
#   ./scripts/deploy/hetzner-destroy.sh            # asks first
#   ./scripts/deploy/hetzner-destroy.sh --yes      # does not
#
# This is the real cost control. An idle demo box bills the same as a busy
# one, and the usual way money gets wasted is a server nobody remembers.
#
# It deletes ONLY resources this project created, identified by the
# shramik-demo label, and refuses anything it does not recognise. There is a
# live trading standby in this account; a teardown script that matches loosely
# is a genuinely dangerous object.
set -euo pipefail

PREFIX="${DEMO_PREFIX:-shramik-demo}"
ASSUME_YES=0
[ "${1:-}" = "--yes" ] && ASSUME_YES=1

ok()  { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

command -v hcloud >/dev/null || die "hcloud CLI is not installed"

if ! hcloud server describe "$PREFIX" >/dev/null 2>&1; then
  ok "no server named \"$PREFIX\" — nothing to destroy"
  exit 0
fi

# The guard that matters. Only a server this project labelled gets deleted.
labels=$(hcloud server describe "$PREFIX" -o format='{{.Labels}}')
case "$labels" in
  *shramik-demo:true*) ;;
  *) die "\"$PREFIX\" is not labelled as a demo server created by this project. Refusing to delete it." ;;
esac

# This box became a general sandbox after it was provisioned. Deleting the
# server would now take unrelated projects with it, so refuse unless the only
# thing on it is this demo — and offer the narrower operation instead.
IP=$(hcloud server ip "$PREFIX")

OTHER=$(ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=6 \
  -i "${SSH_KEY_FILE:-$HOME/.ssh/${PREFIX}_ed25519}" "root@$IP" \
  "ls -1 /opt 2>/dev/null | grep -vx shramik | grep -v containerd" 2>/dev/null || echo UNREACHABLE)

if [ "$OTHER" = "UNREACHABLE" ]; then
  printf '\033[1;33m⚠\033[0m Could not check what else is on this server.\n'
  printf '  Deleting it destroys everything, not just the demo.\n\n'
elif [ -n "$OTHER" ]; then
  printf '\033[1;31m✗ REFUSING\033[0m — other projects are on this server:\n'
  printf '%s\n' "$OTHER" | sed 's/^/    \/opt\//'
  printf '\nDeleting it would take them with it. To remove only the demo:\n\n'
  printf '  ssh -i %s root@%s \\\n' "${SSH_KEY_FILE:-$HOME/.ssh/${PREFIX}_ed25519}" "$IP"
  printf "    'cd /opt/shramik && docker compose -f docker-compose.yml -f docker-compose.prod.yml down -v'\n\n"
  printf 'Pass --force-delete-server only if you genuinely mean the whole machine.\n\n'
  [ "${2:-}" = "--force-delete-server" ] || [ "${1:-}" = "--force-delete-server" ] || exit 1
fi
printf '\nAbout to permanently delete:\n'
printf '  server    %s (%s)\n' "$PREFIX" "$IP"
printf '  firewall  %s\n' "$PREFIX"
printf '  ssh key   %s (Hetzner copy; your local key file is kept)\n\n' "$PREFIX"
printf 'The database volume goes with it. Everything on that box is synthetic\n'
printf 'demo data, so nothing of value is lost — but it is not recoverable.\n\n'

if [ "$ASSUME_YES" -ne 1 ]; then
  read -r -p "Type the server name to confirm: " reply
  [ "$reply" = "$PREFIX" ] || die "not confirmed — nothing deleted"
fi

hcloud server delete "$PREFIX" >/dev/null && ok "server deleted"
hcloud firewall delete "$PREFIX" >/dev/null 2>&1 && ok "firewall deleted" || true
hcloud ssh-key delete "$PREFIX"  >/dev/null 2>&1 && ok "ssh key removed" || true

printf '\n'
ok "billing stopped"
printf '\n'
