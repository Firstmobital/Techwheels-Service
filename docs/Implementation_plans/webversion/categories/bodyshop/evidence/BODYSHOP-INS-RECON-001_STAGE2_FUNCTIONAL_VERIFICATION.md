# BODYSHOP-INS-RECON-001 — Stage 2 functional verification

**Recorded:** 2026-12-04 (IST evening)  
**Production:** `jmdndcphkmaljhwgzqxq`  
**MCP URL (unchanged):** `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp`  
**Dot operator report:** Eight tools visible; five new **read-only** tools operational; latest batch read-back **17/17** at **21:05:31 IST** (event **#3068**).

**Out of scope (explicit):** matcher **v3** activation, live `dry_run: false` corrections, Dot reconnect, Gmail/checkpoint/schedule changes.

---

## 1. Independent read-back verification

| Check | Method | Result |
|-------|--------|--------|
| Latest Dot batch (**ids 3052–3068**, 17 rows) | `verify_insurance_recon_ingest_readback(p_event_id)` × 17 | **17/17 `ok: true`** |
| Event **#3068** ingest time | `insurance_recon_events` | **2026-12-04T21:05:31.137467+05:30** |
| Event **#3068** MCP read-back | `dotVerifyEventReadback` + ingest-scoped JWT | **`ok: true`**, `match_key` **ICICI Lombard\|MOT18022545** |
| Artifact | [STAGE2_READBACK_BATCH.json](./BODYSHOP-INS-RECON-001_STAGE2_READBACK_BATCH.json) | Attached |

**Note:** Ingestion continued after verification (`w3c-phase-b-monitor` latest operational **#3077** at snapshot time). No ingest stall.

---

## 2. OAuth scopes vs server authorization

### 2.1 Stored Dot consent (production DB)

| Item | Value |
|------|--------|
| Active refresh token(s) | **2** non-revoked rows |
| **Scope on latest refresh** (issued **2026-12-04 21:05:00 IST**, rotation during batch) | `insurance_recon:ingest offline_access` |
| Prior refresh (still active until rotation) | `insurance_recon:ingest offline_access` |
| **`insurance_recon:read` on refresh row** | **Not present** |
| **`insurance_recon:correct` on refresh row** | **Not present** |

### 2.2 OAuth metadata (resource + AS)

`scopes_supported`: `insurance_recon:ingest`, `insurance_recon:read`, `insurance_recon:correct`, `offline_access` (unchanged).

### 2.3 MCP edge enforcement (`insurance-recon-mcp/index.ts`)

| Tool group | Required scope (anyOf) |
|------------|-------------------------|
| Ingest | `insurance_recon:ingest` |
| Read tools (`dotGetClaimReconState`, `dotCompareMatcherShadow`, `dotLookupSourceEvent`, `dotListUnresolvedExceptions`, `dotVerifyEventReadback`) | **`insurance_recon:ingest` OR `insurance_recon:read`** |
| `dotApplyCorrection` | **`insurance_recon:correct` only** |

**Why Dot could use read tools without manual reauthorization:** Production tokens still carry **`insurance_recon:ingest`**, which satisfies the read-tool `anyOf` check. This matches edge contract (comment: read allowed on ingest or read). Stage 2 rollout doc’s optional `insurance_recon:read` scope adds explicit read consent but is **not required** for read tools with current edge policy.

### 2.4 Production auth probes (synthetic JWT, same signing secret as edge)

| Call | Token scope | HTTP / JSON-RPC | Result |
|------|-------------|-----------------|--------|
| `dotApplyCorrection` dry_run | ingest | `-32001 Insufficient scope` | **PASS — blocked** |
| `dotApplyCorrection` dry_run | read | `-32001 Insufficient scope` | **PASS — blocked** |
| `dotApplyCorrection` dry_run | correct | `status: dry_run` | **PASS — allowed (dry_run only)** |
| `dotGetClaimReconState` | ingest | 200 + claim payload | **PASS** |

### 2.5 Database RPC (`submit_insurance_recon_correction`)

Additional guard when `auth.uid()` present: `insurance_recon_can_correct()` → admin or `bodyshop_recovery` modify. Dot MCP path uses **service DB role** after OAuth scope gate; UI corrections remain RBAC-gated.

**Stage 2 auth probe side effect:** One **`insurance_recon_corrections`** row (`idempotency_key` `st2-dry-*`, `verification_status` **pending**, target event **75**) from correct-scope **dry_run** MCP test. **No `finalize_insurance_recon_correction`** — event **75** unchanged on ledger. Document for Stage 3 dry-run hygiene.

---

## 3. Correction protection summary

| Layer | Live financial apply (`dry_run: false`) |
|-------|----------------------------------------|
| MCP OAuth | **Blocked** without `insurance_recon:correct` |
| MCP default | `dry_run !== false` → dry_run unless explicitly false |
| DB finalize | Only when not dry_run |

**Status:** Corrections remain **not available** to Dot’s current ingest-only refresh token. Stage 3 requires explicit **`insurance_recon:correct`** consent + Accounts gate before `dry_run: false`.

---

## 4. Matcher v2 vs v3 shadow (read-only, v3 not live)

| Item | Value |
|------|--------|
| `insurance_recon_settings.matcher_version` | **`v2`** |
| Queue (since 2026-03-01 IST) | **1328** `match_key`s |
| Claims with material v2 vs shadow diff (Δmain/gst/tds > ₹0.02) | **436** |
| Full rollup + focus claims | [MATCHER_V2_V3_SHADOW_PRODUCTION.json](./BODYSHOP-INS-RECON-001_MATCHER_V2_V3_SHADOW_PRODUCTION.json) |
| Sweep script | `node scripts/insurance-recon-prod-shadow-sweep.mjs` |

### Focus validation rows

| Case | Finding |
|------|---------|
| **ICICI MOT18182634** | Material shadow diff: v2 `suggested_main` **2089.24** vs v3 shadow `effective_main` **11606.76**; `effective_gst` **2089.24**; liability **13696** — expected GST/MAIN split signal; **do not flip matcher v3** until Accounts sign-off. |
| **SBI MVO4114047** events **#75** vs **#2806** | Same claim, **two `match_key`s** (`SBI General\|…` vs `SBI General Insurance\|…`); both read-back **ok**; duplicate insurer naming — matcher queue treats as separate keys; v3 liability differs between keys (**274528.81** vs **0** on shadow). |
| Latest batch | All ICICI payment advisories in **3052–3068** read-back clean. |

---

## 5. Backup & rollback readiness (pre–Stage 3 / pre–live correct)

| Item | Status |
|------|--------|
| Schema metadata backup | `supabase/backups/full_metadata.sql` (~3.1 MB, Stage 1 window) |
| Full row dump | **Not run** — org may require `npm run db:backup:full` before financial corrections |
| DB rollback | **No DROP** policy; edge rollback = redeploy prior 2-tool MCP per GO/NO-GO §6 |
| Migrations applied | DBL-0120–0125 (Stage 1) — remain in place |

---

## 6. W3c / OAuth / ingest monitoring

| Metric (since Phase B start 2026-12-04 13:25 IST) | Value |
|---------------------------------------------------|--------|
| `token_refreshed` | **53+** (monitor snapshot updated) |
| `refresh_failed` | **0** |
| 30m ingest stall alert | **false** |
| Snapshot | [W3C_MONITOR_SNAPSHOT.json](./BODYSHOP-INS-RECON-001_W3C_MONITOR_SNAPSHOT.json) |
| Monitor command | `node scripts/w3c-phase-b-monitor.mjs` |

**Continue:** Run monitor daily until Phase B end (~**2026-12-07 13:25 IST**); no manual Dot reconnect unless refresh failures appear.

---

## 7. Stage 2 exit assessment

| Criterion | Status |
|-----------|--------|
| Dot reports 8 tools + read path working | **Confirmed** (operator) + **independently verified** read-back batch |
| Read tools without scope expansion | **Expected** per ingest∨read edge policy; document for Platform |
| Corrections gated | **Confirmed** (ingest/read denied; correct dry_run only) |
| matcher v3 off | **Confirmed** (`v2`) |
| W3c Phase B complete | **IN PROGRESS** (not a blocker to Stage 2 functional sign-off; still required before Stage 3 OAuth expansion per programme) |

**Stage 2 functional verification:** **PASS** (read-back + auth gates + shadow inventory).  
**Next:** [Stage 3 dry-run prep](./BODYSHOP-INS-RECON-001_STAGE3_DRY_RUN_PREP.md) — still **no** `dry_run: false`.

---

## 8. Related UI fix (mailbox recon)

Post–Stage 1 mailbox KPI **Bad Request** was traced to oversized PostgREST `.in(match_key)` (fix chunked in `loadInsuranceReconGapRows`). **Deploy web app** to restore mailbox counts; unrelated to Dot MCP Stage 2.