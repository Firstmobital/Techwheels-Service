# BODYSHOP-INS-RECON-001 — Production MCP upgrade GO/NO-GO

**Scope:** Upgrade **existing** Techwheels Insurance Recon MCP (same URL, same plugin identity) from **2 → 8 tools**.  
**Does not include:** Matcher v3 activation, bulk historical corrections, new MCP server, Dot/Gmail/15m schedule changes.  
**Date prepared:** 2026-12-04  
**`origin/main`:** `7c3a135d` (`fix(bodyshop): chunk mailbox recon Supabase .in() queries for large queues`)

---

## Executive decision

| Verdict | **NO-GO** for executing production DB + edge upgrade **today** |
|--------|----------------------------------------------------------------|
| **Reason** | Code and local validation are ready, but **production prerequisites** (E1 migrations applied, edge deploy, formal Accounts/Platform sign-off, Dot 121 audit closure) are **not complete**. |
| **GO when** | All **Blockers** below are **PASS**, then run **Execution sequence** in one maintenance window. |

**Safe to proceed now without upgrade:** Dot **ingest-only** OAuth, 15m schedule, Gmail, W3c refresh, mailbox UI (`7c3a135d` on Vercel).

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
| 9 | **MCP CI workflow** | **PENDING** | `mcp-ci.yml` is **manual** `workflow_dispatch` + change ID — run before edge deploy if policy requires |
| 10 | **Local regression** | **PASS** | `node scripts/insurance-recon-regression.mjs` — 11 PASS (incl. DBL-0125, TP supersede, TA TDS) |
| 11 | **Local MCP E2E** | **PASS** | `bash scripts/run-local-mcp-e2e.sh` — 18/18 (`BODYSHOP-INS-RECON-001_MCP_LOCAL_E2E_RESULTS.json`) |
| 12 | **Production dashboard UAT** | **PARTIAL PASS** | Admin UAT: ingest health OK; mailbox queue loads after chunk fix; integrity RPC **empty until E1 DB** |
| 13 | **Accounts formal sign-off** | **FAIL / PENDING** | E0/E6 require Accounts + Platform signature; **no signed record in repo** |
| 14 | **Dot 121 / GST audit CSV** | **PENDING** | `BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md` — export diff not closed |
| 15 | **W3c Phase B OAuth reliability** | **PASS (operational)** | Prod UI: MCP OAuth refresh OK; last API ingest current; Dot schedule not altered this programme |
| 16 | **Dot historical backfill / self-audit** | **PASS (unchanged)** | Programme constraint: no checkpoint/schedule changes in this upgrade; ingest-only token default preserved |
| 17 | **DB backup before migrate** | **READY (operator)** | Procedure: Supabase dashboard backup **or** `npm run db:backup:metadata` + point-in-time per org policy; record in DB_CHANGE_LEDGER after apply |
| 18 | **Rollback procedures documented** | **PASS** | §6 below + `BODYSHOP-INS-RECON-001_E1_E6_READINESS_REPORT.md` §6 |

---

## 2. Blockers (must be PASS before execute)

1. **Written Accounts + Platform approval** for E1 production apply (reference this document + validation report).  
2. **Production backup** taken and timestamp recorded.  
3. **Apply DBL-0120 → 0125** on `jmdndcphkmaljhwgzqxq` (ledger entries DBL-0120–0125).  
4. **Post-migrate SQL:** paired checks + `refresh_insurance_recon_match_all` (or phased `refresh_insurance_recon_backfill` since Mar 2026).  
5. **Confirm `matcher_version` = `v2`** after 0123 (do **not** set v3 in same window).  
6. **Manual GitHub Actions:** Deploy Supabase Edge Functions with confirm **`DEPLOY`**.  
7. **Verify production `tools/list` = 8** and `dotIngestHealth.operations` length 8.  
8. **Dot smoke:** `dotIngestHealth` + one ingest; **15m schedule still enabled**.  
9. Optional but recommended: **MCP CI** workflow_dispatch with authorised change ID.

---

## 3. Execution sequence (single maintenance window)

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
3. **Do not** re-consent Dot for read/correct unless Accounts authorises separate client/session.  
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
4. **Read/correct tools:** separate OAuth consent for Accounts/Platform verifier client — **not** the Dot ingest plugin unless explicitly approved.  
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