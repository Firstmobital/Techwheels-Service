#!/usr/bin/env bash
# Local Bodyshop Recovery UI against `supabase start` (does not change production .env.local).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
eval "$(supabase status -o env 2>/dev/null | rg '^(ANON_KEY|API_URL)=')"
export VITE_SUPABASE_URL="${API_URL:-http://127.0.0.1:54321}"
export VITE_SUPABASE_ANON_KEY="${ANON_KEY}"
export VITE_INSURANCE_RECON_LOCAL_VALIDATION=1
PORT="${VITE_DEV_PORT:-5174}"
echo "Starting Vite on :${PORT} → ${VITE_SUPABASE_URL}"
exec npm run dev -- --port "$PORT" --strictPort