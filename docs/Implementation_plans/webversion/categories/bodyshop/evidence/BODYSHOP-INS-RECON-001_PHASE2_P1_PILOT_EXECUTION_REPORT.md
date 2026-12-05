# Phase 2 P1 production pilot execution report

**Generated:** 2026-12-05T04:43:33.982Z  
**Pilot result:** **PASS**

## Activation
- `financial_duplicate_dedup`: **true** (pilot)
- Revision: `20261205-dbl-0130`
- Keys refreshed: **22**
- Failed refreshes: **0**

## SBI MVO4114047
- Main: **269875.81** (expected ₹2,69,875.81)
- TDS: **4653** (expected ₹4,653)
- Liability: **274528.81** (expected ₹2,74,528.81)
- Events 75/2806/319 preserved: **true**

## Recovery manifest
- BODYSHOP-INS-RECON-001_P1_PILOT_RECOVERY_MANIFEST.json (no full event payload committed)

## Operational health
```json
{
  "gmail_worker": {
    "note": "Dot reads Gmail and submits via MCP; no parallel Techwheels Gmail worker required.",
    "phase": "C_deferred",
    "status": "not_required"
  },
  "events_last_1h": 1,
  "events_last_6h": 17,
  "ingestion_path": "dot_mcp",
  "events_last_24h": 3042,
  "events_last_30m": 1,
  "latest_event_id": 3199,
  "total_raw_events": 3191,
  "last_api_ingest_at": "2026-12-05T10:00:26.327591+05:30",
  "events_ingested_today": 66,
  "latest_oauth_error_code": "invalid_request",
  "mcp_oauth_last_refresh_at": "2026-12-05T09:57:48.719704+05:30",
  "unique_claims_needs_action": 1070,
  "mcp_oauth_last_refresh_failed_at": "2026-12-04T13:17:13.407121+05:30"
}
```

## GO / NO-GO batched historical refresh
**GO for approval** of controlled batched refresh (non-pilot keys only after sign-off).
