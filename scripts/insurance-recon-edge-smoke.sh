#!/usr/bin/env bash
# BODYSHOP-INS-RECON-001 W2 — curl smoke (run locally with DOT_INGEST_SECRET + SUPABASE_URL set).
set -euo pipefail

: "${DOT_INGEST_SECRET:?set DOT_INGEST_SECRET}"
: "${SUPABASE_URL:?set SUPABASE_URL (https://xxx.supabase.co)}"

BASE="${SUPABASE_URL}/functions/v1/insurance-recon-ingest"
AUTH="Authorization: Bearer ${DOT_INGEST_SECRET}"

echo "=== event create (expect 201) ==="
curl -sS -w "\nHTTP %{http_code}\n" -X POST "${BASE}?route=event" \
  -H "$AUTH" -H "Content-Type: application/json" \
  -d '{
    "source_event_id": "w2-edge-smoke-'"$(date +%s)"'",
    "event_type": "payment_advisory",
    "insurer": "Bajaj General",
    "claim_raw": "OC-27-1401-1801-00004240",
    "net_inr": 1215,
    "evidence_type": "Insurer advice",
    "utr": "EDGE-SMOKE-UTR"
  }'

echo "=== duplicate same id (expect 409) — set SMOKE_ID env to reuse ==="
ID="${SMOKE_ID:-w2-edge-dup-test}"
curl -sS -w "\nHTTP %{http_code}\n" -X POST "${BASE}?route=event" \
  -H "$AUTH" -H "Content-Type: application/json" \
  -d "{\"source_event_id\":\"${ID}\",\"event_type\":\"payment_advisory\",\"insurer\":\"Bajaj General\",\"evidence_type\":\"Insurer advice\",\"net_inr\":1}"
curl -sS -w "\nHTTP %{http_code}\n" -X POST "${BASE}?route=event" \
  -H "$AUTH" -H "Content-Type: application/json" \
  -d "{\"source_event_id\":\"${ID}\",\"event_type\":\"payment_advisory\",\"insurer\":\"Bajaj General\",\"evidence_type\":\"Insurer advice\",\"net_inr\":1}"