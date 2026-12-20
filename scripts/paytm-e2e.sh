#!/usr/bin/env bash
# End-to-end check of the advance journey over the API (no AI): offer -> consent
# -> KFS -> accept (MOCK disbursal) -> payday (MOCK Autopay) -> metric from ledger.
# Run against a fresh `DEMO_DB=paytm_demo ./scripts/demo.sh reset` + migrate, and an API
# started with ADVANCE_DIRECT_API=on (the direct routes skip the agent's gates, so they
# are off in the demo). Optional: DEMO_API=<the demo API> checks they are off there.
set -euo pipefail
API="${API:-http://127.0.0.1:3100}"
DB="${DB:-paytm_demo}"
W=9000000010
pass=0; fail=0
ok()  { printf '\033[1;32m✓\033[0m %s\n' "$*"; pass=$((pass+1)); }
bad() { printf '\033[1;31m✗\033[0m %s\n' "$*"; fail=$((fail+1)); }
j()   { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1]))" "$1"; }

psql -d "$DB" -qc "DELETE FROM otp_challenge WHERE mobile LIKE '900000%'" >/dev/null 2>&1 || true
login() {
  local r c i
  r=$(curl -s -m 10 -X POST "$API/v1/auth/otp" -H 'Content-Type: application/json' -d "{\"mobile\":\"$1\"}")
  c=$(printf '%s' "$r" | j 'd["devCode"]'); i=$(printf '%s' "$r" | j 'd["challengeId"]')
  curl -s -m 10 -X POST "$API/v1/auth/verify" -H 'Content-Type: application/json' \
    -d "{\"challengeId\":\"$i\",\"code\":\"$c\"}" | j 'd["accessToken"]'
}
call() { local tok=$1 m=$2 u=$3 b=${4:-}; curl -s -m 30 -X "$m" "$API$u" -H "Authorization: Bearer $tok" \
  -H 'Content-Type: application/json' ${b:+-d "$b"}; }

WT=$(login $W); AT=$(login 9000000201)
WID=$(psql -d "$DB" -Atc "select id from worker where mobile='$W'")
OTHER=$(psql -d "$DB" -Atc "select id from worker where mobile='9000000020'")
if [ -n "${DEMO_API:-}" ]; then
  dt=$(API=$DEMO_API; login $W)
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$DEMO_API/v1/advance/workers/$WID/offer" -H "Authorization: Bearer $dt")
  [ "$code" = 404 ] && ok "demo API: direct advance routes are off ($code)" || bad "demo API direct route: $code"
fi

b=$(call "$WT" GET /v1/advance/workers/$WID/balance)
[ "$(printf '%s' "$b" | j 'd["earnedRupees"]>0')" = True ] && ok "balance: earned ₹$(printf '%s' "$b" | j 'd["earnedRupees"]'), under review ₹$(printf '%s' "$b" | j 'd["underReviewRupees"]')" || bad "balance: $b"

o=$(call "$WT" POST /v1/advance/workers/$WID/offer)
OFFER=$(printf '%s' "$o" | j 'd["offerId"]'); LIMIT=$(printf '%s' "$o" | j 'd["limitRupees"]'); ELIG=$(printf '%s' "$o" | j 'd["eligibleRupees"]')
[ "$(printf '%s' "$o" | j 'd["decision"]')" = OFFER ] && ok "offer: limit ₹$LIMIT of eligible ₹$ELIG, reasons $(printf '%s' "$o" | j '[r["code"] for r in d["reasons"]]')" || bad "offer: $o"
[ $((LIMIT*2)) -le "$ELIG" ] && ok "limit is within 50% of eligible" || bad "limit above 50%"

r=$(call "$WT" POST /v1/advance/workers/$OTHER/offer)
printf '%s' "$r" | grep -q FORBIDDEN && ok "worker cannot ask for another worker's offer" || bad "cross-worker offer: $r"

AMT=$(( (LIMIT/2)/100*100 )); [ "$AMT" -lt 500 ] && AMT=500
r=$(call "$WT" POST /v1/advance/workers/$WID/kfs "{\"offerId\":\"$OFFER\",\"amountRupees\":$((LIMIT+100))}")
printf '%s' "$r" | grep -q "above the offered limit" && ok "KFS refused above the limit" || bad "over-limit KFS: $r"

k=$(call "$WT" POST /v1/advance/workers/$WID/kfs "{\"offerId\":\"$OFFER\",\"amountRupees\":$AMT,\"language\":\"hi-IN\"}")
KFS=$(printf '%s' "$k" | j 'd["kfsPlaybackId"]')
[ -n "$KFS" ] && ok "KFS rendered for ₹$AMT: repay ₹$(printf '%s' "$k" | j 'd["repayRupees"]') on $(printf '%s' "$k" | j 'd["dueDate"]'), APR $(printf '%s' "$k" | j 'd["aprPercent"]')%" || bad "kfs: $k"

r=$(call "$WT" POST /v1/advance/workers/$WID/accept "{\"offerId\":\"$OFFER\",\"kfsPlaybackId\":\"$KFS\",\"workerWords\":\"हाँ\"}")
printf '%s' "$r" | grep -q CONSENT_REQUIRED && ok "accept refused without lender-sharing consent" || bad "accept w/o consent: $r"

r=$(call "$WT" POST /v1/advance/workers/$WID/consent '{"purpose":"CREDIT","workerWords":"no, I do not agree"}')
printf '%s' "$r" | grep -q "clearly said yes" && ok "a 'no' records no consent" || bad "consent from no: $r"
r=$(call "$WT" POST /v1/advance/workers/$WID/consent '{"purpose":"CREDIT","workerWords":"हाँ?"}')
printf '%s' "$r" | grep -q "clearly said yes" && ok "a questioning 'हाँ?' records no consent" || bad "consent from a question: $r"
r=$(call "$WT" POST /v1/advance/workers/$WID/consent '{"purpose":"CREDIT","workerWords":"हाँ"}')
printf '%s' "$r" | grep -q consentId && ok "consent recorded" || bad "consent: $r"

r=$(call "$AT" POST /v1/advance/workers/$WID/accept "{\"offerId\":\"$OFFER\",\"kfsPlaybackId\":\"$KFS\",\"workerWords\":\"x\"}")
printf '%s' "$r" | grep -q FORBIDDEN && ok "admin cannot accept for the worker" || bad "admin accept: $r"

r=$(call "$WT" POST /v1/advance/workers/$WID/accept "{\"offerId\":\"$OFFER\",\"kfsPlaybackId\":\"$KFS\",\"workerWords\":\"नहीं, अभी नहीं\"}")
printf '%s' "$r" | grep -q "clearly said yes" && ok "a 'no' is refused on the server" || bad "no accepted: $r"
a=$(call "$WT" POST /v1/advance/workers/$WID/accept "{\"offerId\":\"$OFFER\",\"kfsPlaybackId\":\"$KFS\",\"workerWords\":\"हाँ\"}")
[ "$(printf '%s' "$a" | j 'd["status"]')" = DISBURSED ] && ok "accepted and disbursed (MOCK)" || bad "accept: $a"
a2=$(call "$WT" POST /v1/advance/workers/$WID/accept "{\"offerId\":\"$OFFER\",\"kfsPlaybackId\":\"$KFS\",\"workerWords\":\"हाँ\"}")
[ "$(printf '%s' "$a2" | j 'd["replay"]')" = True ] && ok "second accept is an idempotent replay" || bad "replay: $a2"

o2=$(call "$WT" POST /v1/advance/workers/$WID/offer)
[ "$(printf '%s' "$o2" | j 'd["decision"]')" = DECLINE ] && ok "no second advance while one is open" || bad "second offer: $o2"

# A full accept for another worker; prints the advance id.
borrow() {
  local tok=$1 wid=$2 o off lim k kid amt
  o=$(call "$tok" POST /v1/advance/workers/$wid/offer); off=$(printf '%s' "$o" | j 'd["offerId"]'); lim=$(printf '%s' "$o" | j 'd["limitRupees"]')
  amt=$(( (lim/2)/100*100 )); [ "$amt" -lt 500 ] && amt=500
  call "$tok" POST /v1/advance/workers/$wid/consent '{"purpose":"CREDIT","workerWords":"हाँ"}' >/dev/null
  k=$(call "$tok" POST /v1/advance/workers/$wid/kfs "{\"offerId\":\"$off\",\"amountRupees\":$amt}"); kid=$(printf '%s' "$k" | j 'd["kfsPlaybackId"]')
  call "$tok" POST /v1/advance/workers/$wid/accept "{\"offerId\":\"$off\",\"kfsPlaybackId\":\"$kid\",\"workerWords\":\"हाँ जी\"}" | j 'd["advanceId"]'
}
W2T=$(login 9000000020); W2=$OTHER
A2=$(borrow "$W2T" "$W2")
r=$(call "$W2T" POST /v1/advance/workers/$W2/advances/$A2/return '{"workerWords":"हाँ"}')
[ "$(printf '%s' "$r" | j 'd["status"]')" = CANCELLED ] && ok "second worker returned within the look-up day, fee ₹$(printf '%s' "$r" | j 'd["feeRupees"]')" || bad "return: $r"
W3T=$(login 9000000030); W3=$(psql -d "$DB" -Atc "select id from worker where mobile='9000000030'")
A3=$(borrow "$W3T" "$W3")
[ -n "$A3" ] && ok "third worker borrowed" || bad "third borrow failed"

m=$(call "$AT" GET /v1/advance/metrics)
[ "$(printf '%s' "$m" | j 'd["open"]')" = 2 ] && [ "$(printf '%s' "$m" | j 'd["status"]')" = NO_DATA ] && ok "metric before payday: 2 open, nothing matured yet" || bad "metrics: $m"

p=$(call "$AT" POST /v1/advance/sandbox/payday "{\"failWorkerIds\":[\"$W3\"]}")
printf '%s' "$p" | grep -q REPAID && printf '%s' "$p" | grep -q AUTOPAY_FAILED && ok "payday (MOCK): wages paid, one Autopay collected, one failed" || bad "payday: $p"
p2=$(call "$AT" POST /v1/advance/sandbox/payday '{}')
[ "$(printf '%s' "$p2" | j 'd["results"]')" = "[]" ] && ok "a second payday run posts nothing" || bad "rerun: $p2"

m=$(call "$AT" GET /v1/advance/metrics)
[ "$(printf '%s' "$m" | j 'd["status"]')" = STOP ] && ok "metric from ledger: on-time $(printf '%s' "$m" | j 'd["repaidWithin3Days"]')/$(printf '%s' "$m" | j 'd["advancesDue"]') on $(printf '%s' "$m" | j 'd["reportDate"]'), status STOP (failure counted at once; look-up return excluded)" || bad "metrics: $m"

bal=$(psql -d "$DB" -Atc "select sum(case when direction='DR' then amount_paise else -amount_paise end) from ledger_entry where account_type='WORKER_ADVANCE_RECEIVABLE' and worker_id='$WID'")
[ "$bal" = 0 ] && ok "first worker's receivable back to zero in the ledger" || bad "receivable $bal"
ded=$(psql -d "$DB" -Atc "select count(*) from ledger_entry where account_type='WORKER_DEDUCTION'")
[ "$ded" = 0 ] && ok "no wage deduction was ever written" || bad "deductions: $ded"
chain=$(psql -d "$DB" -Atc "select count(*) from ledger_entry e join ledger_entry p on p.id = (select max(id) from ledger_entry where id < e.id) where e.prev_hash <> p.entry_hash")
[ "$chain" = 0 ] && ok "ledger hash chain intact" || bad "broken links: $chain"
unpaid=$(psql -d "$DB" -Atc "select coalesce(sum(case when direction='CR' then amount_paise else -amount_paise end),0) from ledger_entry where account_type='WORKER_WAGE_PAYABLE' and worker_id='$WID' and wage_period='2026-12'")
[ "$unpaid" = 0 ] && ok "payday settled the first worker's December wages on the ledger" || bad "wages unpaid: $unpaid"
o3=$(call "$WT" POST /v1/advance/workers/$WID/offer)
[ "$(printf '%s' "$o3" | j 'd["decision"]')" = DECLINE ] && ok "after payday, no advance against wages already paid" || bad "offer after payday: $o3"

echo "passed $pass, failed $fail"; [ $fail = 0 ]
