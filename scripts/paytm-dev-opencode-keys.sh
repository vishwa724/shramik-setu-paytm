#!/usr/bin/env bash
# Starts the core API with the Anthropic and Sarvam keys taken from OpenCode's local store.
# The keys go only into this process's environment: never printed, never written to disk.
set -euo pipefail
db="$HOME/.local/share/opencode/opencode.db"
k() { sqlite3 -readonly "$db" "select value from credential where active=1 and integration_id='$1' limit 1;" | jq -r '.key // empty'; }
ANTHROPIC_API_KEY="$(k anthropic)"; SARVAM_API_KEY="$(k sarvam)"
[ -n "$ANTHROPIC_API_KEY" ] || { echo "no anthropic key in opencode" >&2; exit 1; }
[ -n "$SARVAM_API_KEY" ] || { echo "no sarvam key in opencode" >&2; exit 1; }
export ANTHROPIC_API_KEY SARVAM_API_KEY
cd "$(dirname "$0")/.."
exec ./scripts/paytm-dev.sh "${1:-api}"
