#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export DOT_OAUTH_JWT_SIGNING_SECRET="${DOT_OAUTH_JWT_SIGNING_SECRET:-local-test-jwt-signing-secret-32b}"
export DOT_INGEST_SECRET="${DOT_INGEST_SECRET:-local-ingest-secret-for-tests-only}"
export SUPABASE_URL="${SUPABASE_URL:-http://127.0.0.1:54321}"
export DOT_RECON_FUNCTIONS_BASE_URL="${DOT_RECON_FUNCTIONS_BASE_URL:-http://127.0.0.1:54321}"

eval "$(supabase status -o env 2>/dev/null | rg '^[A-Z]' || true)"
export SUPABASE_SERVICE_ROLE_KEY="${SUPABASE_SERVICE_ROLE_KEY:-}"

supabase start --ignore-health-check -x logflare,vector >/dev/null 2>&1 || true

# DB migrations + regression (golden + financial assertions)
node scripts/insurance-recon-regression.mjs

CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_jmdndcphkmaljhwgzqxq}"
docker cp "$ROOT/supabase/sql_checks/regression/insurance_recon_tp_mcp_reset.sql" "$CONTAINER:/tmp/_tp_reset.sql"
docker exec -e PGPASSWORD=postgres "$CONTAINER" psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -f /tmp/_tp_reset.sql

# Only non-SUPABASE_* secrets here — CLI auto-injects SUPABASE_URL / SERVICE_ROLE_KEY.
{
  echo "DOT_RECON_FUNCTIONS_BASE_URL=${API_URL:-http://127.0.0.1:54321}"
  echo "DOT_OAUTH_JWT_SIGNING_SECRET=${DOT_OAUTH_JWT_SIGNING_SECRET}"
  echo "DOT_INGEST_SECRET=${DOT_INGEST_SECRET}"
} >"$ROOT/supabase/.env.local"

# Serve edge functions locally
pkill -f "supabase functions serve" 2>/dev/null || true
supabase functions serve insurance-recon-mcp insurance-recon-ingest --no-verify-jwt --env-file "$ROOT/supabase/.env.local" 2>/dev/null &
SERVE_PID=$!
MCP_HEALTH="http://127.0.0.1:54321/functions/v1/insurance-recon-mcp"
for _ in $(seq 1 60); do
  if curl -sf -X POST "$MCP_HEALTH" \
    -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dotIngestHealth"}}' \
    | rg -q 'techwheels-insurance-recon-mcp'; then
    break
  fi
  sleep 1
done

node scripts/insurance-recon-mcp-local-e2e.mjs
EC=$?

kill "$SERVE_PID" 2>/dev/null || true
exit $EC