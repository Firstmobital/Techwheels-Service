# BODYSHOP-INS-RECON-001 — E1–E6 consolidated readiness report

**Branch:** `main` only  
**Date:** 2026-12-04  
**Production status:** **Not deployed** — local implementation complete pending gate.

---

## 1. Completed functionality

| Area | Deliverable |
|------|-------------|
| **E0** | Assessment, SQL checks, export scripts, 129/137 reconcile (prod CSV gitignored) |
| **E1 schema** | DBL-0120 components, DBL-0121 corrections, DBL-0122 shadow sums |
| **E2 ingest** | DBL-0123 ingest v2 fields, supersession on ingest, read-back on create/duplicate |
| **E3 matcher** | Effective columns on `claim_status`; `matcher_version` setting (default **v2**); v3 uses component sums for suggested_* |
| **E2 MCP** | Eight tools incl. `dotLookupSourceEvent`, `dotListUnresolvedExceptions`; E2E `scripts/run-local-mcp-e2e.sh` |
| **E4 liability** | DBL-0125 supersede inserts revision DO; `insurance_recon_effective_tds_inr`; correction history in claim state |
| **OAuth** | `insurance_recon:read`, `insurance_recon:correct` in metadata; **default token scopes unchanged** (ingest only) |
| **UI** | `InsuranceReconIntegrityPanel` — effective GST / liability / TDS columns |
| **Ops** | `scripts/insurance-recon-regression.mjs`, `run-local-mcp-e2e.sh`, `run-local-dashboard-recon.sh` |

---

## 2. Local test results

| Test | Status |
|------|--------|
| `node scripts/insurance-recon-regression.mjs` | **11 PASS / 0 FAIL** (DBL-0120–0125, golden + TP + TA TDS) |
| `bash scripts/run-local-mcp-e2e.sh` | **18 PASS / 0 FAIL** — see `BODYSHOP-INS-RECON-001_MCP_LOCAL_E2E_RESULTS.json` |
| Dashboard local | Sign-in gate + MCP figure parity — `BODYSHOP-INS-RECON-001_DASHBOARD_LOCAL_VALIDATION.md` |
| Production read-only E0 | Previously executed; unchanged |

**Dot 121 export:** Reconcile when CSV available — not blocking.

---

## 3. Unresolved / follow-up

1. **Production DB:** Migrations **not applied** — RPCs undefined on prod until migration gate.  
2. **Edge deploy:** MCP/OAuth code on `main` but **not deployed** — prod still v1 tools only.  
3. **OAuth re-consent:** Dot needs new scopes for read/correct tools after deploy.  
4. **Matcher v3 on prod:** Set `insurance_recon_settings.matcher_version` to `v3` only after shadow sign-off.  
5. **Historical corrections:** Use `submit_insurance_recon_correction` per claim — no bulk backfill in this delivery.  
6. **UAT:** Accounts golden claims on **staging/local** stack with v3 flag.

---

## 4. Migration sequence (production — when approved)

1. `20261205120000_insurance_recon_e1_components_DBL_0120.sql`  
2. `20261205121000_insurance_recon_e1_corrections_DBL_0121.sql`  
3. `20261205122000_insurance_recon_e1_effective_view_DBL_0122.sql`  
4. `20261205130000_insurance_recon_e1_ingest_v2_matcher_v3_DBL_0123.sql`  
5. `20261205131000_insurance_recon_lookup_exceptions_DBL_0124.sql`  
6. `20261205132000_insurance_recon_liability_revision_DBL_0125.sql`  

Then: `refresh_insurance_recon_match_all` backfill for `effective_*` columns.

---

## 5. Deployment plan

1. Accounts + Platform sign this report.  
2. Dot audit + W3c Phase B complete.  
3. Apply migrations on maintenance window.  
4. Deploy `insurance-recon-mcp` + `insurance-recon-dot-oauth` via **manual** `workflow_dispatch` (`DEPLOY`).  
5. Shadow: compare `compare_insurance_recon_matcher_v2_v3` for GST CSV keys.  
6. Flip `matcher_version` to `v3` canary match_keys → full.  
7. Vercel frontend deploy for integrity panel (standard web pipeline — verify auto-deploy policy before push).

---

## 6. Rollback plan

| Step | Rollback |
|------|----------|
| Migrations | No DROP in rollout; set `matcher_version` back to **v2**; corrections append-only — disable `finalize` via revoke if needed |
| Edge | Redeploy previous function bundle from git tag |
| OAuth | Tokens with old scopes continue ingest; remove read/correct from metadata if needed |
| UI | Hide integrity panel via revert commit |

---

## 7. One-time operator actions

1. **MCP discovery:** After OAuth deploy, Dot may need plugin refresh to see new tools.  
2. **OAuth:** Register / consent `insurance_recon:read` and `insurance_recon:correct` for verifier and admin clients (separate from ingest-only Dot token).  
3. **Local:** `supabase start && supabase db reset` — run `scripts/insurance-recon-e1-e6-local-test.sh`.

---

## 8. Production protection confirmed

- No production migrations or edge deploy executed as part of this implementation.  
- Dot schedule, Gmail, W3c Phase B, matcher v2 behavior on prod unchanged until gate.