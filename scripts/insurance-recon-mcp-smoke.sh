#!/usr/bin/env bash
# MCP JSON-RPC smoke (Dot plugin backend).
set -euo pipefail

: "${SUPABASE_URL:?set SUPABASE_URL}"
MCP="${SUPABASE_URL}/functions/v1/insurance-recon-mcp"
OAUTH="${SUPABASE_URL}/functions/v1/insurance-recon-dot-oauth"
ANON="${VITE_SUPABASE_ANON_KEY:-}"

rpc() {
  local method="$1" params="${2:-null}"
  curl -sS -X POST "$MCP" \
    -H "Content-Type: application/json" \
    ${ANON:+-H "apikey: ${ANON}"} \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"${method}\",\"params\":${params}}"
}

echo "=== MCP GET discovery ==="
curl -sS "$MCP" ${ANON:+-H "apikey: ${ANON}"}
echo ""

echo "=== initialize ==="
rpc initialize '{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"1.0"}}'
echo ""

echo "=== tools/list ==="
rpc tools/list '{}'
echo ""

echo "=== dotIngestHealth ==="
rpc tools/call '{"name":"dotIngestHealth","arguments":{}}'
echo ""

if [[ -n "${DOT_OAUTH_CLIENT_ID:-}" && -n "${DOT_OAUTH_CLIENT_SECRET:-}" ]]; then
  echo "=== oauth client_credentials token ==="
  TOKEN_JSON=$(curl -sS -X POST "$OAUTH" \
    -H "Content-Type: application/x-www-form-urlencoded" \
    ${ANON:+-H "apikey: ${ANON}"} \
    -d "grant_type=client_credentials&client_id=${DOT_OAUTH_CLIENT_ID}&client_secret=${DOT_OAUTH_CLIENT_SECRET}")
  ACCESS=$(node -e "const j=JSON.parse(process.argv[1]); if(!j.access_token) process.exit(1); console.log(j.access_token)" "$TOKEN_JSON")
  SID="mcp-smoke-$(date +%s)"
  echo "=== dotIngestEvent (expect 201) ==="
  curl -sS -X POST "$MCP" \
    -H "Content-Type: application/json" \
    -H "Authorization: Bearer ${ACCESS}" \
    ${ANON:+-H "apikey: ${ANON}"} \
    -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"dotIngestEvent\",\"arguments\":{\"source_event_id\":\"${SID}\",\"event_type\":\"payment_advisory\",\"insurer\":\"Bajaj General\",\"evidence_type\":\"Insurer advice\",\"net_inr\":1}}}"
  echo ""
  if [[ -n "${DOT_OAUTH_REFRESH_TOKEN:-}" ]]; then
    echo "=== oauth refresh_token grant ==="
    REFRESH_JSON=$(curl -sS -X POST "$OAUTH" \
      -H "Content-Type: application/x-www-form-urlencoded" \
      ${ANON:+-H "apikey: ${ANON}"} \
      -d "grant_type=refresh_token&refresh_token=${DOT_OAUTH_REFRESH_TOKEN}&client_id=${DOT_OAUTH_CLIENT_ID}&client_secret=${DOT_OAUTH_CLIENT_SECRET}&resource=$(node -e "console.log(encodeURIComponent(process.argv[1]))" "$MCP")")
    echo "$REFRESH_JSON"
    REF_ACCESS=$(node -e "const j=JSON.parse(process.argv[1]); if(!j.access_token) process.exit(1); console.log(j.access_token)" "$REFRESH_JSON" 2>/dev/null || true)
    if [[ -n "${REF_ACCESS:-}" ]]; then
      echo "=== dotIngestEvent after refresh (expect 201) ==="
      SID2="mcp-smoke-refresh-$(date +%s)"
      curl -sS -X POST "$MCP" \
        -H "Content-Type: application/json" \
        -H "Authorization: Bearer ${REF_ACCESS}" \
        ${ANON:+-H "apikey: ${ANON}"} \
        -d "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"dotIngestEvent\",\"arguments\":{\"source_event_id\":\"${SID2}\",\"event_type\":\"payment_advisory\",\"insurer\":\"Bajaj General\",\"evidence_type\":\"Insurer advice\",\"net_inr\":1}}}"
      echo ""
    fi
  fi
fi

echo "=== oauth metadata (refresh_token grant supported?) ==="
curl -sS "${OAUTH}?well_known=oauth-authorization-server" ${ANON:+-H "apikey: ${ANON}"}
echo ""

echo "=== DONE ==="