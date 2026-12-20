#!/usr/bin/env bash
#
# Create the demo server on Hetzner Cloud. Idempotent and additive only.
#
#   ./scripts/deploy/hetzner-provision.sh
#
# Reads no secrets of its own: authentication comes from the hcloud context
# you created with `hcloud context create`.
#
# WHAT THIS WILL NOT DO
#
# It creates resources named with the DEMO_PREFIX and touches nothing else.
# It never deletes, never reconfigures an existing server, and refuses to
# proceed if a name is already taken by something it did not create. That
# matters here specifically: this account also holds the passive standby for
# a live trading system, and a provisioning script that "helpfully" adopts an
# existing server is exactly how such a thing gets damaged.
set -euo pipefail

PREFIX="${DEMO_PREFIX:-shramik-demo}"
# Cost first, on instruction.
#
# Hetzner prices by location: the EU sites (Falkenstein, Nuremberg, Helsinki)
# are the cheapest, and Singapore and the US carry a location surcharge for
# identical hardware. Falkenstein it is.
#
# The trade is latency — roughly 150ms from India rather than ~60ms from
# Singapore. Noticeable in a demo, not disruptive: nothing here is chatty, and
# the supervisor app is built for far worse connections than that.
#
# Helsinki is deliberately NOT the default even though it costs the same:
# that region already holds the passive standby for a live trading system, and
# keeping the demo elsewhere removes any chance of confusing the two.
LOCATION="${HETZNER_LOCATION:-fsn1}"     # Falkenstein — cheapest tier
# cx23, not the cheaper cpx11. The deploy builds both images ON the server,
# and a TypeScript plus Vite build in cpx11's 2 GB risks an OOM kill during
# demo preparation. EUR 0.50/month is not worth that.
TYPE="${HETZNER_TYPE:-cx23}"             # 2 vCPU / 4 GB / 40 GB
IMAGE="${HETZNER_IMAGE:-ubuntu-24.04}"
KEY_FILE="${SSH_KEY_FILE:-$HOME/.ssh/${PREFIX}_ed25519}"

say()  { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

command -v hcloud >/dev/null || die "hcloud CLI is not installed"
hcloud server list >/dev/null 2>&1 || die \
  "hcloud is not authenticated. Run: hcloud context create $PREFIX"

# ── a dedicated key, never a shared one ─────────────────────────────────────
# A demo box that strangers will be poking at should not share a key with the
# rest of your infrastructure.
if [ ! -f "$KEY_FILE" ]; then
  say "generating a dedicated SSH key at $KEY_FILE"
  ssh-keygen -t ed25519 -N '' -C "$PREFIX" -f "$KEY_FILE" >/dev/null
  ok "key generated"
fi

if ! hcloud ssh-key describe "$PREFIX" >/dev/null 2>&1; then
  say "registering the public key"
  hcloud ssh-key create --name "$PREFIX" --public-key-from-file "${KEY_FILE}.pub" >/dev/null
fi
ok "ssh key ready"

# ── firewall ────────────────────────────────────────────────────────────────
# Applied at Hetzner's network layer, not on the host. That distinction
# matters: Docker writes its own iptables rules and can punch through a
# host firewall, but it cannot reach outside the machine to open a cloud one.
if ! hcloud firewall describe "$PREFIX" >/dev/null 2>&1; then
  say "creating firewall (22, 80, 443 inbound; nothing else)"
  hcloud firewall create --name "$PREFIX" >/dev/null
  for port in 22 80 443; do
    hcloud firewall add-rule "$PREFIX" \
      --direction in --protocol tcp --port "$port" \
      --source-ips 0.0.0.0/0 --source-ips ::/0 \
      --description "inbound $port" >/dev/null
  done
fi
ok "firewall ready — the database and API publish no public port"

# ── what this will actually cost ────────────────────────────────────────────
# Read from the API rather than assumed, and printed before anything is
# created, because "cheapest" is a claim worth checking against the bill.
say "price check"
if hcloud server-type describe "$TYPE" -o json >/tmp/st.json 2>/dev/null; then
  python3 - "$LOCATION" <<'PYPRICE' || true
import json, sys
loc = sys.argv[1]
st = json.load(open('/tmp/st.json'))
for p in st.get('prices', []):
    if p.get('location') == loc:
        m = float(p['price_monthly']['gross'])
        h = float(p['price_hourly']['gross'])
        print(f"  {st['name']}: {st['cores']} vCPU, {st['memory']}GB RAM, {st['disk']}GB disk")
        print(f"  {loc}: EUR {m:.2f}/month (EUR {h:.4f}/hour)")
        print(f"  three weeks, then destroyed: about EUR {h*24*21:.2f}")
        break
else:
    print(f"  {loc} not offered for {st['name']}")
PYPRICE
  rm -f /tmp/st.json
fi

# ── server ──────────────────────────────────────────────────────────────────
if hcloud server describe "$PREFIX" >/dev/null 2>&1; then
  # Refuse to adopt. If the name exists, either this script made it (fine, we
  # reuse it) or something else did (not fine, and not ours to touch).
  existing_labels=$(hcloud server describe "$PREFIX" -o format='{{.Labels}}')
  case "$existing_labels" in
    *shramik-demo:true*) ok "server \"$PREFIX\" already exists — reusing it" ;;
    *) die "a server named \"$PREFIX\" exists but was not created by this script. Refusing to touch it." ;;
  esac
else
  say "creating $TYPE in $LOCATION"
  hcloud server create \
    --name "$PREFIX" \
    --type "$TYPE" \
    --image "$IMAGE" \
    --location "$LOCATION" \
    --ssh-key "$PREFIX" \
    --firewall "$PREFIX" \
    --label shramik-demo=true \
    --label purpose=government-demo \
    >/dev/null
  ok "server created"
fi

IP=$(hcloud server ip "$PREFIX")

say "waiting for ssh"
for i in $(seq 1 60); do
  if ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=4 \
         -i "$KEY_FILE" "root@$IP" true 2>/dev/null; then
    ok "reachable after ${i}s"; break
  fi
  sleep 2
  [ "$i" -eq 60 ] && die "server did not become reachable"
done

printf '\n'
printf '%.0s─' {1..64}; printf '\n'
ok "provisioned"
printf '  server   %s (%s, %s)\n' "$PREFIX" "$TYPE" "$LOCATION"
printf '  address  %s\n' "$IP"
printf '  key      %s\n' "$KEY_FILE"
printf '\nNEXT — add this A record in your DNS provider:\n\n'
printf '  Type   A\n'
printf '  Name   shramik-demo\n'
printf '  Value  %s\n' "$IP"
printf '  TTL    600 seconds (the shortest GoDaddy offers, so it propagates fast)\n\n'
printf 'Then run:\n'
printf '  ACME_EMAIL=you@example.in ./scripts/deploy/hetzner-deploy.sh\n\n'
printf 'The deploy refuses to start until that record resolves, because a\n'
printf 'certificate cannot be issued before it does.\n\n'
