#!/usr/bin/env bash
# Run the Paytm prototype locally: risk service + core API on the paytm_demo database.
# Dev-only signing values are generated per run; real provider keys come from
# services/core/.env, which you fill in yourself and which git ignores.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "${1:-}" in
  risk)
    cd "$ROOT/services/risk"
    exec .venv/bin/uvicorn risk.app:app --host 127.0.0.1 --port "${RISK_PORT:-8090}"
    ;;
  api)
    cd "$ROOT/services/core"
    npm run build >/dev/null
    # Development sign-in returns the code in the response: listen on this machine only.
    export NODE_ENV=development PORT="${PORT:-3100}" HOST="${HOST:-127.0.0.1}"
    export DATABASE_URL="${DATABASE_URL:-postgres://localhost:5432/paytm_demo}"
    export JWT_SECRET="${JWT_SECRET:-$(openssl rand -hex 32)}" OTP_PEPPER="${OTP_PEPPER:-$(openssl rand -hex 32)}"
    export DEMO_LOGIN_PREFIX="${DEMO_LOGIN_PREFIX:-900000}" RAILS_MODE=mock
    export DEMO_AS_OF="${DEMO_AS_OF:-2026-12-16}" RISK_URL="http://127.0.0.1:${RISK_PORT:-8090}"
    exec node dist/main.js
    ;;
  dashboard)
    # The compliance dashboard (with the Lending page) on :5173, proxied to the API.
    cd "$ROOT/apps/dashboard"
    export CORE_URL="${CORE_URL:-http://127.0.0.1:${PORT:-3100}}"
    exec npx vite --host 127.0.0.1 --port "${DASHBOARD_PORT:-5173}" --strictPort
    ;;
  *) echo "usage: $0 risk|api|dashboard" >&2; exit 1 ;;
esac
