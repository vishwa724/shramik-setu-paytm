#!/usr/bin/env bash
#
# Measure what the write path actually sustains.
#
#   ./scripts/loadtest.sh [concurrency] [seconds]
#
# The claim in the concept paper is that national scale is about ninety
# attendance requests a second, because a gang syncs as one batch rather than
# as forty-five separate marks. That number is arithmetic. This measures.
#
# It drives POST /v1/attendance/bulk-sync with realistic gang-sized batches
# against a real database, and reports throughput, latency and — the figure
# that actually matters — attendance rows written per second.
set -uo pipefail

API="${API:-http://localhost:3000}"
CONC="${1:-8}"
SECS="${2:-30}"
GANG="${GANG_SIZE:-45}"
MOBILE="${LOAD_MOBILE:-9000000001}"
OUT=$(mktemp -d)
# A nonce per run. Idempotency keys are remembered by the server, and a key
# reused across runs with a different payload is correctly refused with 409 —
# which is the API behaving properly and the load test measuring nothing.
RUN=$(date +%s)-$$
trap 'rm -rf "$OUT"' EXIT

say() { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()  { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

command -v python3 >/dev/null || die "python3 is required"
curl -sf -m 5 "$API/health" >/dev/null || die "no API at $API"

say "signing in as $MOBILE"
R=$(curl -s -m 10 -X POST "$API/v1/auth/otp" -H 'Content-Type: application/json' \
      -d "{\"mobile\":\"$MOBILE\"}")
CODE=$(printf '%s' "$R" | sed -n 's/.*"devCode":"\([0-9]*\)".*/\1/p')
CHAL=$(printf '%s' "$R" | sed -n 's/.*"challengeId":"\([^"]*\)".*/\1/p')
[ -n "$CODE" ] || die "no demo code returned — set DEMO_LOGIN_PREFIX on the API"
TOKEN=$(curl -s -m 10 -X POST "$API/v1/auth/verify" -H 'Content-Type: application/json' \
          -d "{\"challengeId\":\"$CHAL\",\"code\":\"$CODE\"}" \
        | sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p')
[ -n "$TOKEN" ] || die "could not sign in"

say "collecting deployments to write against"
DEPLOYMENTS=$(curl -s -m 20 "$API/v1/roster" -H "Authorization: Bearer $TOKEN" \
  | python3 -c "
import json,sys
d=json.load(sys.stdin)
ids=[w['deploymentId'] for s in d.get('sites',[]) for g in s.get('gangs',[]) for w in g.get('workers',[])]
print('\n'.join(ids))")
N=$(printf '%s\n' "$DEPLOYMENTS" | grep -c . || echo 0)
[ "$N" -gt 0 ] || die "the roster is empty — seed the demo data first"
say "$N deployments available, batches of $GANG, $CONC workers, ${SECS}s"

printf '%s\n' "$DEPLOYMENTS" > "$OUT/deps.txt"

# Each worker loops: build a batch, post it, record the latency in ms.
worker() {
  local id="$1" end=$(( $(date +%s) + SECS )) i=0
  while [ "$(date +%s)" -lt "$end" ]; do
    i=$((i+1))
    python3 - "$OUT/deps.txt" "$GANG" "$id" "$i" > "$OUT/body-$id.json" <<'PY'
import json, sys, random, datetime
deps = [l.strip() for l in open(sys.argv[1]) if l.strip()]
gang, wid, it = int(sys.argv[2]), sys.argv[3], sys.argv[4]
# A distinct work date per iteration so every request is a real INSERT rather
# than a duplicate the server can short-circuit. Measuring the fast path would
# flatter the result.
# Distinct per (worker, iteration): a stride co-prime with the span, so two
# workers never land on the same day and turn a write into a duplicate.
day = (datetime.date(2000, 1, 1)
       + datetime.timedelta(days=(int(wid) * 7919 + int(it) * 13) % 7000)).isoformat()
picked = random.sample(deps, min(gang, len(deps)))
print(json.dumps({
    "deviceId": f"load-{wid}",
    "events": [{
        "clientRef": f"{wid}-{it}-{n}", "deploymentId": d, "workDate": day,
        "status": "PRESENT", "hoursWorked": 8, "overtimeHours": 0,
        "capturedAt": day + "T07:30:00Z", "deviceId": f"load-{wid}",
    } for n, d in enumerate(picked)],
}))
PY
    curl -s -o /dev/null -w '%{http_code} %{time_total}\n' -m 60 \
      -X POST "$API/v1/attendance/bulk-sync" \
      -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
      -H "Idempotency-Key: load-$RUN-$id-$i" \
      --data-binary @"$OUT/body-$id.json" >> "$OUT/times-$id.txt"
  done
}

say "running"
START=$(date +%s)
for i in $(seq 1 "$CONC"); do worker "$i" & done
wait
ELAPSED=$(( $(date +%s) - START ))

cat "$OUT"/times-*.txt > "$OUT/all.txt" 2>/dev/null
python3 - "$OUT/all.txt" "$ELAPSED" "$GANG" <<'PY'
import sys
rows = [l.split() for l in open(sys.argv[1]) if l.strip()]
elapsed, gang = max(int(sys.argv[2]), 1), int(sys.argv[3])
ok = [float(t) for c, t in rows if c == '207']
bad = [c for c, _ in rows if c != '207']
if not ok:
    print('  no successful requests:', set(bad) or 'none at all'); raise SystemExit(1)
from collections import Counter
ok.sort()
p = lambda q: ok[min(int(len(ok) * q), len(ok) - 1)] * 1000
print()
codes = Counter(c for c, _ in rows)
print(f'  requests          : {len(rows)}')
for code, n in sorted(codes.items()):
    label = 'accepted' if code == '207' else ('client timeout / no reply' if code == '000' else 'FAILED')
    print(f'    HTTP {code:<4}        : {n}  {label}')
print(f'  duration          : {elapsed}s')
print(f'  REQUESTS / SECOND : {len(ok) / elapsed:.1f}')
print(f'  MARKS / SECOND    : {len(ok) * gang / elapsed:.0f}   (batches of {gang})')
print()
print(f'  latency p50       : {p(0.50):.0f} ms')
print(f'  latency p90       : {p(0.90):.0f} ms')
print(f'  latency p99       : {p(0.99):.0f} ms')
print(f'  slowest           : {ok[-1]*1000:.0f} ms')
print()
PY
ok "done"
