# Recovery Preview — Issues diagnostics (DBL-0178)

**Date:** 2026-12-09  
**Route:** `/bodyshop-recovery/preview` → **Issues** tab  
**Baseline:** DBL-0177 production (`6c4c4a0b`) + live matcher / P8 managed queue  

## Delivered

| Item | Detail |
|------|--------|
| **UI** | New **Issues** tab: grouped KPIs + case table (nature, advice/posted/gaps, blocking reason, Email Recon / repair card links) |
| **Data** | `buildRecoveryPreviewIssuesDashboard` — `mailbox_recon` + `managed_exceptions_open` + in-period DMS invoice flags; no parallel issue DB |
| **Filters** | Reuses page insurer + search; per-KPI drill; zero-count KPIs retained |
| **Deep links** | `/bodyshop-recovery?recon=mailbox&filter=…&q=<match_key>` opens Email Recon with filter + highlight |
| **Build** | `npm run build` pass |

### Code

- `src/lib/bodyshopRecoveryPreviewIssues.ts`
- `src/components/BodyshopRecoveryPreviewIssuesPanel.tsx`
- `src/lib/bodyshopRecoveryPreview.ts` — loads `listInsuranceReconManagedExceptionsOpen()`
- `src/lib/insuranceReconAudit.ts` — `listInsuranceReconManagedExceptionsOpen`
- `src/pages/BodyshopRecoveryPreviewPage.tsx`, `BodyshopRecoveryPage.tsx` (URL params)
- `scripts/bodyshop-recovery-preview-issues.harness.ts` (unit smoke; run under Vite test env if needed)

## Live KPI cross-check (production SQL, 2026-12-09)

Authoritative row counts the UI derives after refresh:

| Signal | Live count | Issues KPI |
|--------|------------|------------|
| `action_code = NO_CARD` | 834 | **NO_CARD** unique claims |
| REF_MISSING (action or exception_codes) | 57 | **REF_MISSING** |
| Open managed `GST_DOUBLE_COUNT_RISK` | 254 | **GST_DOUBLE_COUNT** (P8 + integrity flag) |
| Cards with >1 match_key | 0 | **Multi match key** (post DBL-0177 rekey) |
| Open managed queue (all codes) | 875 NO_CARD + 254 GST + … | **Managed** tags per claim |

**GST_DOUBLE_COUNT_RISK 246 → 254:** Post–DBL-0177 live `sync_bodyshop_insurance_recon_backfill` and matcher refresh opened additional P8 fingerprints on claims that already had GST drift flags in `integrity_flags` — not a duplicate logic path. Each open row is reachable under **Issues → GST_DOUBLE_COUNT** with `managed_codes` and Email Recon link for the `match_key`.

## Nature classification (case table)

- **Missing evidence** — REF_MISSING, missing Gmail received, excluded-only advisory  
- **Valid exclusion** — batch/bank excluded latest mail only (hidden when lone OK excluded row)  
- **Financial conflict** — BATCH_LEAK, duplicate evidence, GST double-count, amount mismatch  
- **Automation defect** — open matcher exceptions with postable advice  
- **Historical / stale** — KPI revision not on dedup stamp  

Issues drop off on **Refresh** when matcher / managed queue clears (no hardcoded audit totals).

## Deployment

1. Merge to `main` → Vercel production (admin-only preview unchanged).  
2. Operators: open **Recovery → Preview → Issues**; click KPI; verify case row vs Email Recon.  
3. For DBL-0177 residuals (57 REF_MISSING, 834 NO_CARD): use case links → Dot §5.3 / §5.4 duplicate ingest.

## Governance

- **Diagnostic only** — no financial writes, no new reconciliation rules.  
- DBL ledger row: **DBL-0178** (UI + client aggregation).