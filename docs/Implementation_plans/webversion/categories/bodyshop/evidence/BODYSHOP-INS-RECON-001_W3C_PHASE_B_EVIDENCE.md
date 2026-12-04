# W3c Phase B — 72h unattended reliability

**W3c resolved:** **No** — acceptance incomplete.

| Field | Value |
|-------|--------|
| **Started (IST)** | **2026-12-04 13:25:39** |
| **Expected end (IST)** | **2026-12-07 ~13:25:39** |
| **Dot** | Filter Insurance Emails |
| **Reconnect** | `authorize_approved` **13:23:40** · `token_issued` (auth code + refresh) **13:23:44** |

## Baseline ingest (genuine)

| Field | Value |
|-------|--------|
| **event_id** | **158** |
| **ingested_at (DB)** | 2026-12-04T13:25:38.602907+05:30 |
| **source_event_id** | `1a2400a4ffad6cca:1a2400a4ffad6cca:claim-row-1` |
| **insurer** | Bajaj General |
| **claim** | OC-27-1401-1801-00004711 / RJ45CX8884 |
| **net_inr** | 2226 |
| **utr** | SCBLN52026120300819915 |
| **source_system** | `chatgpt_dot` |

Smoke rows **excluded** from KPIs: `mcp-smoke%`, `w3c-%`, `w1-smoke%`, `w2-edge-smoke%` (DBL-0117 + health RPC).

## Acceptance (72h from start)

| # | Criterion | Status | Notes |
|---|-----------|--------|--------|
| B0 | Reauth + authenticated Dot ingest | **PASS** | Event 158 |
| B1 | ≥3 `token_refreshed` in 24h | **PASS** | 33+ since start; 0 `refresh_failed` — snapshot [W3C_MONITOR_SNAPSHOT.json](./BODYSHOP-INS-RECON-001_W3C_MONITOR_SNAPSHOT.json) |
| B1a | First automatic refresh after start | **PASS** | **13:30:21 IST** (~5m after Phase B start) |
| B2 | Ingest after access-token expiry w/o reconnect | **LIKELY PASS** | Operational ingest continuing; formal close at 72h review |
| B3 | Authenticated `dotIngestEvent` after renewal | **IN PROGRESS** | Tied to B2 close at consolidated GO/NO-GO |
| B4 | 72h no routine manual reconnect | **IN PROGRESS** | |
| B5 | Historical + realtime backfill advances | **IN PROGRESS** | Dot checkpoint (not DB); watch new operational `event_id`s |
| B6 | Pending preserved on transient failure | **IN PROGRESS** | |

## Stall rule (platform)

Investigate if **two consecutive ~15m Dot runs** produce **zero operational ingest** while Dot reports validated pending mail (ingest health stall banner + no `event_id` advance >30m with open mailbox exceptions).

## Monitoring

```bash
# From repo root (loads .env.local)
node scripts/w3c-phase-b-monitor.mjs
```

```sql
-- OAuth since Phase B start
SELECT created_at AT TIME ZONE 'Asia/Kolkata' AS ist, event, grant_type, error_code, meta
FROM public.insurance_recon_oauth_audit
WHERE created_at >= '2026-12-04 13:25:39+05:30'
ORDER BY created_at DESC;

-- Operational ingest since Phase B start
SELECT id, ingested_at, insurer, source_event_id
FROM public.insurance_recon_events e
WHERE public.insurance_recon_event_is_operational(e.source_event_id)
  AND e.ingested_at >= '2026-12-04 13:25:39+05:30'
ORDER BY id DESC;
```

**UI:** Bodyshop Recovery → Mailbox recon → **Ingestion health**.

## End (blank until complete)

- **End time (IST):** _______________
- **Declared by:** _______________
- **W3c resolved:** _______________