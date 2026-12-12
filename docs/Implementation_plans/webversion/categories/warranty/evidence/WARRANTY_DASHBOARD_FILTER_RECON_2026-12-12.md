# Warranty Dashboard global filters — reconciliation (2026-12-12)

## Scope

Production project `techwheels-services` (`jmdndcphkmaljhwgzqxq`). Validates **filter decoding** and **FSB service_date** intersection for Dec 2026 (2026-12-01 … 2026-12-12).

## Nine branch × vehicle combinations (FSB unique SR)

After `service_date` period filter and distinct `(branch, portal, normalized sr)`:

| Combo | Unique SR | Notes |
|-------|-----------|--------|
| ALL_ALL | 402 | All in-period FSB |
| ALL_PV | 402 | All rows PV |
| ALL_EV | 0 | No EV FSB in window |
| Sitapura_ALL | 402 | Single branch with data |
| Sitapura_PV | 402 | |
| Sitapura_EV | 0 | No EV at Sitapura in window |
| Ajmer_ALL | 0 | No Ajmer FSB in window |
| Ajmer_PV | 0 | |
| Ajmer_EV | 0 | |

**Interpretation:** Intersection logic is consistent — EV and Ajmer slices correctly return zero without fallback to PV/Sitapura.

Prior SR dedupe recon reported **401** unique SR for the same window (app-level dedupe key). SQL row distinct count **402** — investigate single SR normalization edge if counts must match exactly in UI.

## Code validation

- `npm run test:warranty-dashboard-filters` — scope matrix + FY preset bounds
- `npm run test:warranty-fsb-reporting` — FSB reporting date + dedupe

## Unverified / limitations

1. **Portal inference** for non-FSB tables: unknown encoded portal may still map via existing `inferPortal` rules (documented in JSONB mappings); not re-audited per source in this pass.
2. **RBAC:** Branch/vehicle “All” does not widen SQL beyond Supabase RLS; dashboard does not add a second permission layer.
3. **UI screenshots:** Production Vercel requires login — not captured in this session.
4. **Deployment:** Changes not deployed until merged and released on the normal pipeline.

## Changed files (global filters)

- `src/lib/reportQueries.ts` — FY + all-dates presets
- `src/lib/branches.ts` — `WARRANTY_REPORT_BRANCH_OPTIONS`
- `src/pages/ReportsPage.tsx` — warranty filter profile, reset, branch encoding
- `src/pages/reports/components/ReportFiltersPanel.tsx` — warranty UX
- `src/pages/reports/types.ts` — `resetGlobalFilters`
- `src/pages/reports/warranty/WarrantyDashboardReport.tsx` — scope, drill clear, labels
- `src/lib/warranty/dashboardModel.ts` — `warrantyDashboardScopeFromBranch`
- `scripts/warranty-dashboard-filters.harness.ts`