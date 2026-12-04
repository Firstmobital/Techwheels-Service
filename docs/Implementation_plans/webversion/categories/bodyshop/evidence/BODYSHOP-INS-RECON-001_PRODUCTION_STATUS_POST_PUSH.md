# BODYSHOP-INS-RECON-001 — Production status (living snapshot)

**Last verified:** 2026-12-04 (IST evening)  
**Git HEAD (`origin/main`):** `d893c720` — production dashboard UAT screenshots + doc (`cf6c22cc` insurance recon / DBL-0125 on history; `1c00ba39` Vercel TS fix).

**No production migration apply or edge `DEPLOY` has been run for E1/E6.**

---

## Verified remotely

| Check | Result |
|-------|--------|
| **Production MCP `tools/list`** | **2 tools:** `dotIngestHealth`, `dotIngestEvent` |
| **Production MCP GET** | `techwheels-insurance-recon`, URL unchanged |
| **`dotIngestHealth` operations** | `["dotIngestHealth","dotIngestEvent"]` only |
| **OAuth protected resource** | `scopes_supported`: `insurance_recon:ingest`, `offline_access` (ingest path unchanged) |
| **Edge deploy workflow** | **Manual only** (`workflow_dispatch` + `DEPLOY`); last success **2026-12-04 ~07:45 UTC** (pre–8-tool bundle) |
| **GitHub Actions** | Docs Validate **success** on `d893c720`; Mobile CI **failure** (unrelated) |
| **Vercel Production** | **sha `d893c720` / `c4983dcc`** @ 2026-12-04T12:28:09Z; `npm run build` **PASS** on current `main` |
| **Dashboard UAT** | Authenticated prod — ingestion health OK; audit/integrity RPC errors until E1 DB (see `BODYSHOP-INS-RECON-001_DASHBOARD_LOCAL_VALIDATION.md`) |

---

## Supabase migrations (linked project `jmdndcphkmaljhwgzqxq`)

`supabase migration list --linked`: **DBL-0120–0125** (`20261205120000` … `20261205132000`) appear **local only** (Remote column empty).

**Latest remote migration version observed:** `20261204163857` (2026-12-04 16:38:57 UTC) — aligns with W3c/OAuth wave, **not** E1 component/correction/MCP-read RPCs.

**Inference:** Production DB still on **matcher v2** semantics (`effective_*` / `get_insurance_recon_claim_state` / correction RPCs **not** live until E1 migrations applied).

---

## Upgrade existing MCP plugin: 2 → 8 tools (same URL, no new server)

**Goal:** Deploy code on `main` to `insurance-recon-mcp` + `insurance-recon-dot-oauth` at the **existing** URL; Dot **Retry discovery** on the same plugin entry.

### Phase A — Database (approved window; not yet run)

1. Apply migrations in order: DBL-0120 → 0121 → 0122 → 0123 → 0124 → **0125** (use `apply-sql-files.mjs` or approved apply path; record in DB_CHANGE_LEDGER).
2. Run `refresh_insurance_recon_match_all` (or phased backfill) for `effective_*` columns.
3. **Keep** `insurance_recon_settings.matcher_version` = **`v2`** until shadow sign-off.
4. Run `node scripts/insurance-recon-regression.mjs` against staging/snapshot if available.

### Phase B — Edge (manual Actions only)

1. GitHub → **Deploy Supabase Edge Functions** → type **`DEPLOY`**.
2. Confirm steps deploy: `insurance-recon-mcp`, `insurance-recon-dot-oauth`, `insurance-recon-ingest`, `insurance-recon-dot-gateway` (workflow file).
3. Verify:
   - `POST …/insurance-recon-mcp` `{"method":"tools/list"}` → **8** tool names.
   - `dotIngestHealth` → `operations` length **8**.
   - OAuth metadata includes `insurance_recon:read`, `insurance_recon:correct` in **scopes_supported** (ingest default unchanged until Dot re-consent).

### Phase C — Dot operator (no new plugin)

1. **Retry discovery** on existing **Techwheels Insurance Recon** plugin.
2. Confirm W3c Phase B ingest + 15m schedule still green (`get_insurance_recon_ingest_health`).
3. Optional: separate OAuth consent for read/correct scopes (production Dot token stays ingest-only until then).
4. Shadow `dotCompareMatcherShadow` on golden claims before matcher v3 flip.

### Phase D — Frontend

- Vercel already ships integrity panel columns from `cf6c22cc`; full behavior needs DB RPCs from Phase A.

### Rollback

- Redeploy **previous** edge bundle (2-tool MCP); set `matcher_version` = `v2`; do not delete correction audit rows.