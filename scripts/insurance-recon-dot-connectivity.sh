#!/usr/bin/env bash
# BODYSHOP-INS-RECON-001 W3 — Dot OAuth path smoke (simulates ChatGPT Action).
set -euo pipefail

: "${DOT_OAUTH_CLIENT_ID:?set DOT_OAUTH_CLIENT_ID}"
: "${DOT_OAUTH_CLIENT_SECRET:?set DOT_OAUTH_CLIENT_SECRET}"
: "${SUPABASE_URL:?set SUPABASE_URL}"

BASE="${SUPABASE_URL}/functions/v1"
ANON="${VITE_SUPABASE_ANON_KEY:-}"

echo "=== gateway health (GET, no auth) ==="
curl -sS -w "\nHTTP %{http_code}\n" "${BASE}/insurance-recon-dot-gateway?route=health"

echo "=== oauth token (client_credentials) ==="
TOKEN_JSON=$(curl -sS -X POST "${BASE}/insurance-recon-dot-oauth" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  ${ANON:+-H "apikey: ${ANON}"} \
  -d "grant_type=client_credentials&client_id=${DOT_OAUTH_CLIENT_ID}&client_secret=${DOT_OAUTH_CLIENT_SECRET}")
echo "$TOKEN_JSON" | head -c 200
echo ""

ACCESS=$(node -e "const j=JSON.parse(process.argv[1]); if(!j.access_token) process.exit(1); console.log(j.access_token)" "$TOKEN_JSON")

echo "=== ingest via gateway (expect 201) ==="
SID="dot-connectivity-$(date +%s)"
curl -sS -w "\nHTTP %{http_code}\n" -X POST "${BASE}/insurance-recon-dot-gateway?route=event" \
  -H "Authorization: Bearer ${ACCESS}" \
  -H "Content-Type: application/json" \
  ${ANON:+-H "apikey: ${ANON}"} \
  -d "{
    \"source_event_id\": \"${SID}\",
    \"event_type\": \"payment_advisory\",
    \"insurer\": \"Bajaj General\",
    \"claim_raw\": \"OC-27-1401-1801-00004240\",
    \"evidence_type\": \"Insurer advice\",
    \"net_inr\": 1
  }"

echo "=== duplicate (expect 409) ==="
curl -sS -w "\nHTTP %{http_code}\n" -X POST "${BASE}/insurance-recon-dot-gateway?route=event" \
  -H "Authorization: Bearer ${ACCESS}" \
  -H "Content-Type: application/json" \
  ${ANON:+-H "apikey: ${ANON}"} \
  -d "{
    \"source_event_id\": \"${SID}\",
    \"event_type\": \"payment_advisory\",
    \"insurer\": \"Bajaj General\",
    \"evidence_type\": \"Insurer advice\",
    \"net_inr\": 1
  }"

echo "=== bad token (expect 401) ==="
curl -sS -w "\nHTTP %{http_code}\n" -X POST "${BASE}/insurance-recon-dot-gateway?route=event" \
  -H "Authorization: Bearer invalid" \
  -H "Content-Type: application/json" \
  ${ANON:+-H "apikey: ${ANON}"} \
  -d '{"source_event_id":"x","event_type":"payment_advisory","insurer":"x","evidence_type":"Insurer advice"}'

echo "=== DONE ==="