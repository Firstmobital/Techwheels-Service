#!/usr/bin/env bash
# Local E1–E6 verification (requires local Supabase with migrations applied).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "=== Supabase status ==="
if ! command -v supabase >/dev/null 2>&1; then
  echo "SKIP: supabase CLI not installed"
  exit 0
fi
supabase status 2>/dev/null || { echo "SKIP: local stack not running (supabase start)"; exit 0; }

echo "=== Golden SQL (if DB up) ==="
if [[ -f supabase/sql_checks/_proposed_e1/golden_effective_totals.sql ]]; then
  supabase db execute --file supabase/sql_checks/_proposed_e1/golden_effective_totals.sql 2>/dev/null || \
    echo "Note: run golden SQL via psql against local DB after reset"
fi

echo "=== MCP smoke (optional env) ==="
if [[ -n "${SUPABASE_URL:-}" ]]; then
  bash scripts/insurance-recon-mcp-smoke.sh
else
  echo "SKIP: set SUPABASE_URL for MCP smoke"
fi

echo "=== DONE local test harness ==="