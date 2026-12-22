# W3c Phase B — 72h unattended reliability

**W3c resolved:** **No** — acceptance incomplete.

**2026-12-21 DBL-0250:** Root cause + fix documented in [`BODYSHOP-W3C-OAUTH-RCA-DBL-0250_2026-12-21.md`](./BODYSHOP-W3C-OAUTH-RCA-DBL-0250_2026-12-21.md). **72h window restarted:** **2026-12-21 15:40 IST** → **2026-12-24 15:40 IST** (supersedes 17 Dec window for OAuth reliability sign-off).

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
| B4 | 72h no routine manual reconnect | **IN PROGRESS** (new window) | Prior window **FAIL** (14 Dec + 17 Dec 10:35 reconnect). **New** 72h clock from **17 Dec 12:52:20 IST** (see recovery section) |
| B5 | Historical + realtime backfill advances | **RESUMED** (partial) | Ingest resumed **17 Dec**; Dot backlog **not** complete (138 + 721 pending per Dot) |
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

## 17 Dec 2026 — Production recovery verification (platform read-only)

Independent verification **17 Dec ~13:31 IST** (service_role; no Dot/credential interruption).

| Check | Result |
|-------|--------|
| Last pre-recovery event | **#7312** ingested **14 Dec 17:31:52 IST** |
| Dot-reported window **#7313–#7336** | **24** rows — **confirmed** (ingest **12:52:59** → **13:09:44 IST**) |
| First recovery event **#7313** | `chatgpt_dot` · `mailbox_evidence` · `excluded_from_post: true` · email received **16 Dec 19:45:55 IST** |
| **#7336** | ingested **13:09:44 IST** · received **28 Sep 13:22 IST** (historical mailbox) |
| Subsequent ingest (same audit) | **#7357+** through **13:31:40 IST** — schedule still advancing |
| Duplicate `source_event_id` (id &gt; 7312) | **None** |
| Financial postings on new events | **0** settlement lines · no auto-apply rows since recovery |
| Ingest rules | All new rows **`mailbox_evidence`** + **`excluded_from_post: true`** (evidence path; no posting storm) |
| Email-received mix (id &gt; 7312) | **36** with `source_email_received_at` after **14 Dec 17:31** stall · **6** historical (received before stall) |

### OAuth after **17 Dec 10:35** reconnect

| IST | Event | Ops acceptance |
|-----|-------|----------------|
| 10:35:07 | `authorize_approved` | Manual reconnect (before recovery) |
| 10:35:09 | `token_issued` | Refresh issued |
| 12:45:36 | `refresh_failed` `invalid_grant` | **Excluded** — isolated invalid-refresh test |
| 12:52:20 | `token_refreshed` `rotated: true` | **First operational auto-refresh** |
| 12:59:13 | `token_refreshed` | Consecutive |
| 13:07:40 | `token_refreshed` | Consecutive |
| 13:14:35 | `token_refreshed` | Consecutive |
| 13:29:40 | `token_refreshed` | Consecutive |

**Automatic refresh count (operational):** **5** consecutive refreshes · **no** manual reconnect between **12:52** and audit end. Refresh-token chain: single lineage from **10:35** issue through **6** rotated rows (latest unrevoked at **13:29:40**). First ingest **12:52:59** ≈ **39s** after first post-test refresh.

### Health RPC + monitor (post-recovery)

- `mcp_oauth_session_state`: **refresh_current**
- `ingest_execution_state`: **ingesting_recently**
- `mcp_oauth_refresh_is_recent`: **true**
- `mcp_oauth_fail_after_last_refresh`: **false**
- `node scripts/w3c-phase-b-monitor.mjs`: **exit 0** (re-run after recovery; exit **2** expected while stall persisted pre-12:52)

### Phase B 72h observation (new window)

| Field | Value |
|-------|--------|
| **Prior Phase B (4 Dec)** | **Not** closed — B4 failed |
| **Proposed observation start (IST)** | **2026-12-17 12:52:20** (first operational `token_refreshed` after excluding 12:45 test) |
| **Proposed observation end (IST)** | **2026-12-20 12:52:20** |
| **Justification** | Operational ingest + ≥3 consecutive auto-refreshes on same auth chain without interim reconnect |
| **Not equivalent to** | Backlog completion or **W3c resolved** |

**Remaining blockers:** Dot-reported **138** outage-period + **721** historical sources pending; **1** schema validation failure held for retry (Dot-side; not DB-verified); **72h** B4/B2/B3 not elapsed on new window; live Vercel health panel not re-checked in browser this pass.

## 17 Dec 2026 — Final acceptance attempt (interim checkpoint ~13:51 IST)

**Closure verdict:** **NO-GO** — **72h observation window not complete** (elapsed **~1.0h** · remaining **~71.0h** · earliest close **20 Dec 2026 12:52:20 IST**).

| Observation field | Value |
|-------------------|--------|
| **Window start (IST)** | **2026-12-17 12:52:20** |
| **Window end (IST)** | **2026-12-20 12:52:20** |
| **Recovery baseline** | Event **#7312** (14 Dec 17:31:52 IST) |
| **Audit timestamp (IST)** | **2026-12-17 ~13:51** |

### Commands executed (platform)

```bash
date && TZ=Asia/Kolkata date
node scripts/w3c-phase-b-monitor.mjs   # exit 2 — see note below
node --input-type=module -e '…'        # observation-window OAuth + ingest RPC queries (service_role via .env.local)
```

Production URL opened for health panel: `https://techwheels-service.vercel.app/bodyshop/recovery/mailbox-recon` → **staff login required** (no visual panel match recorded this pass).

### Observation-window evidence (12:52:20 IST → audit time)

| Check | Result |
|-------|--------|
| Manual `authorize_approved` in window | **None** |
| `token_refreshed` in window | **7** @ 12:52, 12:59, 13:07, 13:14, 13:29, 13:40, 13:47 IST (`rotated: true`) |
| `refresh_failed` in window | **None** (12:45 test **before** window start — excluded) |
| Operational ingest in window | **60** rows · latest **#7372** @ **13:50:13 IST** |
| Max ingest gap since **#7313** | **~15 min** (within 15m schedule) |
| Duplicate `source_event_id` (id &gt; 7312) | **None** |
| Settlement lines on new events | **0** |
| Health RPC | `refresh_current` · `ingesting_recently` · `mcp_oauth_refresh_is_recent: true` |

**Email received vs ingest (operational, in window):** ingest day **2026-12-17: 60**; email-received days **2026-12-16: 39**, **2026-12-17: 11**, **2026-09-28: 10**; missing `source_email_received_at` in window **0**. Platform `get_insurance_recon_email_received_progress`: **1911** operational rows still missing received_at since 2026-03-01 (not blocking ingest).

**Outage-period backlog (platform):** **50** events with `source_email_received_at` after **14 Dec 17:31** stall ingested since window start — **does not** imply Dot **138** pending outage sources cleared (source-level backlog not stored in DB).

**Dot mailbox checkpoint:** No new Dot-exported checkpoint artifact in repo; last operator report **138 + 721** pending — **not re-verified** with `dotGetEmailReceivedProgress` this pass.

**Schema validation retry:** No operational row in DB with schema/validation failure payload since recovery; Dot-held retry **not** platform-confirmed.

### `w3c-phase-b-monitor.mjs` (17 Dec 13:50 IST)

- **Exit code:** **2**
- **Cause:** Script still keys off **4 Dec** `PHASE_B_START_IST`; `alerts.refresh_failures_since_start: 4` (historical `invalid_grant` including pre-window **12:45** test) — **not** observation-window failures.
- **Live health alerts at run time:** `stall_no_operational_ingest_30m: false`; OAuth session / ingest execution / refresh-recent **all clear**.
- Full JSON: agent-local `/tmp/w3c-monitor-1797495641.json` (~1.9MB); refresh monitor after **20 Dec 12:52 IST** for closure run.

### Acceptance criteria (new 72h window only)

| # | Criterion | Status | Notes |
|---|-----------|--------|--------|
| B0 | Reauth + authenticated Dot ingest | **PASS** | **#7313+** after recovery |
| B1 | ≥3 `token_refreshed` in 24h | **PASS** | **7** in first ~1h of window |
| B1a | First automatic refresh after window start | **PASS** | **12:52:20 IST** |
| B2 | Ingest after access expiry w/o reconnect | **IN PROGRESS** | Refreshes + ingest continuing; formal sign-off at **72h** |
| B3 | `dotIngestEvent` after token renewal | **IN PROGRESS** | Ingest after each refresh bucket; no Dot chat export this pass |
| B4 | 72h no manual reconnect | **IN PROGRESS** | **~1h / 72h** elapsed; no reconnect in window |
| B5 | Historical + realtime backfill advances | **FAIL** (interim) | Outage + historical backlog **incomplete** per Dot |
| B6 | Pending preserved on transient failure | **IN PROGRESS** | No transient OAuth failure in window |

**W3c resolved:** remains **No**. **Do not** close Phase B or mark tracked work complete until **after 2026-12-20 12:52:20 IST** with all criteria **PASS**.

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