# BODYSHOP-INS-RECON-001 — E1–E6 programme tracker (`main` only)

**Workflow:** All work on `main`. No feature branches or PRs unless explicitly requested.  
**Production:** Commit/push to `main` does **not** auto-deploy Supabase Edge Functions (manual `workflow_dispatch` + `DEPLOY`). Migrations under `supabase/migrations/_proposed_e1/` are **excluded** from normal apply until moved and approved.

---

## Phase status

| Phase | Scope | Status |
|-------|--------|--------|
| **E0** | Read-only prod assessment, golden tests, GST CSV, payload deep-dive, 129/137 reconcile | **Complete** (Dot 121 diff pending CSV) |
| **E1** | DBL-0120–0122 migrations | **On main** (local apply only) |
| **E2** | MCP bidirectional tools + ingest v2 DBL-0123 | **On main** (edge not deployed) |
| **E3** | Matcher v3 flag + effective columns + integrity panel | **On main** (prod default v2) |
| **E4** | Historical correction via `submit_insurance_recon_correction` | **RPC ready**; no bulk migration |
| **E5** | `list_insurance_recon_integrity_alerts` + UI panel | **On main** |
| **E6** | Local test script + readiness report | **On main**; UAT gate pending |

---

## Deliverables inventory (E0 + E1 on `main`)

| Category | Location |
|----------|----------|
| E0 results | `BODYSHOP-INS-RECON-001_E0_READ_ONLY_ASSESSMENT_RESULTS.md` |
| Dot 121 reconcile | `BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md` |
| GST CSV strict/broad | `BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_*_prod.csv` |
| Payload JSON | `BODYSHOP-INS-RECON-001_E0_PAYLOAD_DEEP_DIVE_events.json` |
| E2E architecture | `BODYSHOP-INS-RECON-001_E2E_DATA_INTEGRITY_ASSESSMENT.md` |
| E1 contracts / security / migration / shadow / regression | `BODYSHOP-INS-RECON-001_E1_*.md` |
| E0 SQL checks | `supabase/sql_checks/e0/` (23 files) |
| E0 scripts | `scripts/e0-gst-only-export.mjs`, `e0-payload-export.mjs`, `e0-dot-audit-diff.mjs` |
| Proposed migrations | `supabase/migrations/_proposed_e1/` |

---

## Next implementation tasks (main, local)

1. **E2 — MCP:** Add `dotGetClaimReconState`, `dotCompareMatcherShadow`, `dotApplyCorrection` (dry-run default); scope helpers; **deploy only after gate**.  
2. **E2 — Ingest v2:** Optional `payment_component`, `email_date_ist`, `liability_amount_inr` in MCP schema + ingest RPC (backward compatible).  
3. **E1 apply (local Supabase):** Run `_proposed_e1` on local/stack branch DB; golden SQL in `supabase/sql_checks/_proposed_e1/`.  
4. **E3 — Matcher v3:** `refresh_insurance_recon_match_v3` behind `insurance_recon_matcher_version` setting; shadow RPC on prod read-only.  
5. **E0 closure:** Dot CSV → `e0-dot-audit-diff.mjs` → update reconciliation doc.  
6. **E6:** Extend `insurance-recon-mcp-smoke.sh` + golden claims from regression plan.

---

## Production protection checklist

- [x] Dot ingest, 15m schedule, backfill, W3c Phase B — unchanged this session  
- [x] No prod SQL migrations applied for E1  
- [x] No edge function deploy  
- [x] No matcher v2 replacement on prod  
- [ ] Confirm before any push: no accidental `supabase db push` of `_proposed_e1`