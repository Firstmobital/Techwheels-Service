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
| B4 | 72h no routine manual reconnect | **FAIL** (interim) | Manual OAuth **14 Dec 12:01**, **17 Dec 10:35**; automated closure blocked until new 72h window |
| B5 | Historical + realtime backfill advances | **INTERRUPTED** | Last operational ingest **7312** @ **14 Dec 17:31:52 IST** |
| B6 | Pending preserved on transient failure | **IN PROGRESS** | |

## 17 Dec 2026 — OAuth reliability audit (recorded findings)

Production read-only audit (service_role, no credential export):

| Finding | Evidence |
|---------|----------|
| Automatic refresh works in normal operation | **1,034+** `token_refreshed` since Phase B start (4 Dec) |
| Refresh failures | **5** × `invalid_grant` — **4 Dec 13:17** (post-rotate burst) · **14 Dec 11:10:40–45** (1× success **11:10:37** then 3× fail) |
| **Not confirmed:** `invalid_grant` @ **14 Dec 17:45** | OAuth audit **empty** 17:30–18:00 IST; last refresh **17:29:31**; last ingest **17:31:52** |
| Post-17:31 stop | **No** `refresh_failed` after **11:10**; **no** refresh attempts logged after **17:29** until **17 Dec** reconnect |
| Health false-positive | Legacy logic treated “last refresh &gt; last fail” as healthy while refresh **stale** — addressed **DBL-0237** |
| Recovery | Reconnect **17 Dec 10:35** — **not** sufficient alone; require auto-refresh + ingest before ops closure |

**Operator recovery (P0):** See `BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md` — confirm scope `insurance_recon:ingest offline_access`, PKCE S256, **resume Filter Insurance Emails 15m schedule** + historical checkpoint per `BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md` §3.3c (same `source_event_id` on retry; dedup by ingest).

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