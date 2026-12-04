# BODYSHOP-INS-RECON-001 — Production MCP upgrade GO/NO-GO

**Scope:** Upgrade **existing** Techwheels Insurance Recon MCP (same URL, same plugin identity) from **2 → 8 tools**.  
**Does not include:** Matcher v3 activation, bulk historical corrections, new MCP server, Dot/Gmail/15m schedule changes.  
**Date prepared:** 2026-12-04  
**`origin/main`:** `0b9585f8` — see [PRODUCTION_ROLLOUT_FOUR_STAGES.md](./BODYSHOP-INS-RECON-001_PRODUCTION_ROLLOUT_FOUR_STAGES.md)

---

## Executive decision

| Verdict | **NO-GO** for executing production DB + edge upgrade **today** |
|--------|----------------------------------------------------------------|
| **Reason** | See **§A Approval blockers** — not all cleared. |
| **GO when** | Approval blockers **PASS**; then execute **[Four-stage rollout](./BODYSHOP-INS-RECON-001_PRODUCTION_ROLLOUT_FOUR_STAGES.md)** Stage 1. |

**Safe now (no E1 deploy):** Dot ingest-only OAuth, 15m schedule, Gmail, W3c Phase B monitor, mailbox UI.

**Rollout plan:** Four stages (Infrastructure → Dot read-back → Controlled corrections → Matcher v3). Objective includes **Dot using** read/correct tools, not only exposing them.

---

## A. Approval blockers (genuine gates — cannot deploy without)

| # | Blocker | Status |
|---|---------|--------|
| A1 | **Written Accounts + Platform approval** for production E1 apply + edge deploy | **PENDING** |
| A2 | **W3c Phase B** complete **or** explicit Platform **waiver** before Stage 2 scope expansion | **IN PROGRESS** (72h to ~2026-12-07 13:25 IST) |
| A3 | **Accounts approval** for correction window (Stage 3 live `dry_run: false`) | **PENDING** |
| A4 | **Accounts approval** for matcher **v3** (Stage 4) | **PENDING** |
| A5 | **Dot 121 / GST self-audit** closure (Stage 4 financial sign-off) | **PENDING** |
| A6 | **Production backup** taken and recorded (immediately before Stage 1 migrate) | **PENDING** |

---

## B. Deployment activities (execute in Stage 1+ after blockers cleared)

| # | Activity | Status |
|---|----------|--------|
| B1 | **MCP CI** `workflow_dispatch` PASS | **FAIL** (re-run after BL-10–12 cleared) |
| B2 | Apply **DBL-0120–0125** on production | **PENDING** |
| B3 | Backfill `effective_*` / refresh matches | **PENDING** |
| B4 | Manual edge **`DEPLOY`** (8-tool bundle) | **PENDING** |
| B5 | Verify `tools/list` = 8; ingest smoke | **PENDING** |
| B6 | Plugin **Retry discovery** | **PENDING** (Stage 1 optional; Stage 2 required) |
| B7 | OAuth **scope expansion** on **same** plugin (`read` → `correct`) | **PENDING** (Stages 2–3) |
| B8 | Shadow reconciliation + v3 flip | **PENDING** (Stage 4) |

---

## 1. Pre-deployment confirmations

| # | Gate | Status | Evidence |
|---|------|--------|----------|
| 1 | **DBL-0120–0125** on `origin/main` | **PASS** | Six files under `supabase/migrations/20261205120000` … `20261205132000` |
| 2 | **Eight MCP tools** in edge code on `main` | **PASS** | `insurance-recon-mcp/index.ts`: `dotIngestHealth`, `dotIngestEvent`, `dotGetClaimReconState`, `dotCompareMatcherShadow`, `dotLookupSourceEvent`, `dotListUnresolvedExceptions`, `dotVerifyEventReadback`, `dotApplyCorrection` |
| 3 | **`matcher_version` default v2** after 0123 | **PASS** | `INSERT … ('matcher_version', 'v2')` in DBL-0123; flip to v3 is **separate** controlled step |
| 4 | **E1 migrations applied on production DB** | **FAIL** | `supabase migration list --linked`: `20261205120000`–`0125` **local only**; latest remote `20261204163857` |
| 5 | **Production edge bundle (8 tools)** | **FAIL** | Live `tools/list` returns **2 tools**; last manual edge deploy ~2026-12-04 07:45 UTC |
| 6 | **GitHub `main` — web/docs** | **PASS** | Docs Validate **success** on recent pushes |
| 7 | **GitHub `main` — Mobile CI** | **N/A / FAIL** | Mobile Customer App CI failing (unrelated to recon); **not a recon blocker** if web build verified |
| 8 | **Vercel Production** | **PASS** | Deploy **`7c3a135d`** 2026-12-04T12:31:05Z; `npm run build` **PASS** on `main` |
| 9 | **MCP CI workflow** | **FAIL** | Run [47335827472](https://github.com/Firstmobital/Techwheels-Service/actions/runs/47335827472); details [MCP_CI_RESULTS.json](./BODYSHOP-INS-RECON-001_MCP_CI_RESULTS.json); recon edge `deno check` **PASS** locally |
| 10 | **Local regression** | **PASS** | `node scripts/insurance-recon-regression.mjs` — 11 PASS (incl. DBL-0125, TP supersede, TA TDS) |
| 11 | **Local MCP E2E** | **PASS** | `bash scripts/run-local-mcp-e2e.sh` — 18/18 (`BODYSHOP-INS-RECON-001_MCP_LOCAL_E2E_RESULTS.json`) |
| 12 | **Production dashboard UAT** | **PARTIAL PASS** | Admin UAT: ingest health OK; mailbox queue loads after chunk fix; integrity RPC **empty until E1 DB** |
| 13 | **Accounts formal sign-off** | **PENDING** | **Approval blocker A1/A3/A4** — not a deploy step |
| 14 | **Dot 121 / GST audit CSV** | **PENDING** | **Approval blocker A5** |
| 15 | **W3c Phase B 72h OAuth** | **IN PROGRESS** | Started 2026-12-04 13:25 IST; **not resolved** — **blocker A2** before Stage 2 scope |
| 16 | **Dot backfill / 15m schedule** | **IN PROGRESS** | Checkpoint in Dot; ingest active — **do not reset** during rollout |
| 17 | **MCP CI manual run** | **PENDING** | **Deploy activity B1** — required before Stage 1 edge |
| 18 | **DB backup before migrate** | **READY (operator)** | **Blocker A6** at execute time; ledger after apply |
| 19 | **Rollback procedures documented** | **PASS** | §6 below + `BODYSHOP-INS-RECON-001_E1_E6_READINESS_REPORT.md` §6 |

---

## 2. Stage 1 execution summary (detail in four-stage doc)

1. MCP CI PASS → backup → DBL-0120–0125 → backfill → confirm **matcher v2** → edge **`DEPLOY`** → verify 8 tools → ingest smoke.  
2. **Do not** expand Dot OAuth scope in Stage 1.

Full steps: [PRODUCTION_ROLLOUT_FOUR_STAGES.md](./BODYSHOP-INS-RECON-001_PRODUCTION_ROLLOUT_FOUR_STAGES.md).

---

## 3. Execution sequence (Stage 1 maintenance window)

**Order is mandatory.** Do **not** deploy edge before DB RPCs exist.

### Phase 0 — Freeze & backup (15 min)

1. Announce maintenance; **do not** disable Dot schedule or Gmail.  
2. Supabase **backup** + note recovery point.  
3. Record operator + start time in ticket.

### Phase 1 — Database (DBL-0120 → 0125)

Apply in order (repo paths):

1. `20261205120000_insurance_recon_e1_components_DBL_0120.sql`  
2. `20261205121000_insurance_recon_e1_corrections_DBL_0121.sql`  
3. `20261205122000_insurance_recon_e1_effective_view_DBL_0122.sql`  
4. `20261205130000_insurance_recon_e1_ingest_v2_matcher_v3_DBL_0123.sql`  
5. `20261205131000_insurance_recon_lookup_exceptions_DBL_0124.sql`  
6. `20261205132000_insurance_recon_liability_revision_DBL_0125.sql`  

**Tooling:** Approved org path (`scripts/apply-sql-files.mjs` or `supabase db push` per governance).  
**After each batch:** run matching `supabase/sql_checks/` where present.

### Phase 2 — Backfill effective columns (matcher still v2)

```sql
SELECT public.refresh_insurance_recon_backfill('2026-03-01T00:00:00+05:30'::timestamptz);
-- or refresh_insurance_recon_match_all per operator policy
```

Verify:

```sql
SELECT value FROM public.insurance_recon_settings WHERE key = 'matcher_version';
-- must be v2
```

### Phase 3 — Edge functions (same URLs)

GitHub → **Deploy Supabase Edge Functions** → input **`DEPLOY`**.

Deploy at minimum:

- `insurance-recon-mcp`  
- `insurance-recon-dot-oauth`  
- `insurance-recon-ingest`  
- `insurance-recon-dot-gateway`  

(per `.github/workflows/deploy-edge-functions.yml`)

**Verify:**

```bash
curl -sS -X POST 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp' \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Expect **8** tool names.  
`dotIngestHealth` → `operations` array length **8**.  
OAuth metadata → `scopes_supported` includes `insurance_recon:read`, `insurance_recon:correct` (ingest default unchanged).

### Phase 4 — Dot & UI (no new plugin)

1. **Retry discovery** on existing **Techwheels Insurance Recon** plugin ([DOT_PLUGIN_SETUP.md](./BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md)).  
2. **Do not** change MCP URL, client id, or Dot schedule.  
3. **Stage 1 only:** keep Dot scope `insurance_recon:ingest offline_access`. Stages 2–3 expand scope on **same** plugin per four-stage doc.  
4. Refresh Bodyshop Recovery → Mailbox recon; integrity panel should load (may be empty until v2≠effective flags exist).  
5. Run Dot verification prompt (health + optional single ingest).

### Phase 5 — Shadow (before matcher v3 or prod corrections)

- Read-only: `dotCompareMatcherShadow` / `compare_insurance_recon_matcher_v2_v3` on golden `match_key`s (E0 CSV keys).  
- **Do not** set `matcher_version` to `v3`.  
- **Do not** run `dotApplyCorrection` with `dry_run: false` on production until Accounts approves correction window.

---

## 4. Ingestion compatibility (throughout upgrade)

| Concern | Mitigation |
|---------|------------|
| Dot token scopes | `DOT_DEFAULT_SCOPES` remains **`insurance_recon:ingest offline_access`** — existing refresh tokens keep working |
| `dotIngestEvent` contract | Unchanged required fields; E1 fields optional; duplicates still `duplicate` |
| `dotIngestHealth` | Still unauthenticated; health JSON additive only |
| New tools | Require **`insurance_recon:read`** / **`insurance_recon:correct`** — **not** issued to Dot by default |
| MCP URL / plugin name | Unchanged |
| Matcher behaviour | **v2** remains active for `suggested_*` until explicit v3 flip |
| Ledger / auto-post | No new auto-post; corrections append-only |

---

## 5. Plugin discovery & OAuth (existing entry only)

**URL (unchanged):**  
`https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp`

**After edge deploy:**

1. ChatGPT → Plugins → **Techwheels Insurance Recon** → **Retry discovery** (expect 8 tools).  
2. **Do not** delete plugin, Dot, or Gmail connections.  
3. Dot production connection: keep scope  
   `insurance_recon:ingest offline_access`  
   (see [DOT_PLUGIN_SETUP.md](./BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md)).  
4. **Stages 2–3:** one-time **disconnect/reconnect** on same plugin with `read` then `correct` in Scope (ingest always included server-side). Escalate to a second client_id only if the connector cannot hold correct scope.  
5. If discovery fails: check Advanced OAuth (Resource = `.../insurance-recon-mcp`, PKCE S256, Token/Auth URLs = `.../insurance-recon-dot-oauth`).  
6. W3c reconnect procedure applies only if refresh breaks — **not** required for tool discovery alone.

---

## 6. Rollback

| Layer | Action |
|-------|--------|
| **Matcher** | `UPDATE insurance_recon_settings SET value = 'v2' WHERE key = 'matcher_version';` |
| **Edge** | Redeploy **previous** edge bundle (2-tool MCP) via git tag + manual `DEPLOY` |
| **DB** | **No DROP** in rollback; E1 columns/RPCs remain; disable correction use operationally |
| **OAuth** | Ingest tokens unaffected; revoke read/correct clients if issued |
| **UI** | Revert Vercel deploy only if integrity UI breaks (optional) |
| **Dot** | Retry discovery after edge rollback; ingest continues on 2-tool bundle |

---

## 7. Post-upgrade (separate gates — not in this window)

1. Shadow sign-off → `matcher_version` = `v3` (canary `match_key`s first).  
2. Accounts-approved **correction** window → `dotApplyCorrection` live.  
3. Close Dot **121** CSV reconciliation.  
4. Update `BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md` tool table to list 8 tools (docs-only).

---

## 8. Sign-off checklist (execute only when all ticked)

- [ ] Accounts — production E1 apply approved  
- [ ] Platform — backup taken  
- [ ] Platform — migrations 0120–0125 applied + checks PASS  
- [ ] Platform — `matcher_version` confirmed **v2**  
- [ ] Platform — edge `DEPLOY` + **8 tools** verified  
- [ ] Dot operator — health + ingest smoke + schedule confirmed  
- [ ] Recovery UI — mailbox + ingest health OK  

**Authorised executor:** _______________  
**Date/time (IST):** _______________