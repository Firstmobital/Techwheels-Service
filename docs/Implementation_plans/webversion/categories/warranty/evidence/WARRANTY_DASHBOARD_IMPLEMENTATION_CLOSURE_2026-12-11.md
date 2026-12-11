# Warranty Dashboard — Final Implementation Closure Report

**Date (IST):** 2026-12-11 (final)  
**Route:** `/reports/warranty/warranty-dashboard`  
**References:** `local_folder/Reference/warrantydashboard_praposal/WARRANTY_DASHBOARD_PROPOSAL.md`, design PNG

## Publication status

| Stage | Status |
|---|---|
| Implementation + build + harness | **Complete** |
| Git commit / push to `origin/main` | See latest commit on `main` (this publication pass) |
| Vercel production | Deploys from `main`; verify at https://techwheels-service.vercel.app/reports/warranty/warranty-dashboard |
| Authenticated UI screenshots | **Requires your staff login** (see § Browser verification) |

## Production KPI snapshot (harness + live Supabase, 2026-12-11)

| KPI | Value |
|---|---:|
| Rollup claims (10 types + SPL supplements) | 40,721 |
| Open / settled / rejected | 19,080 / 18,579 / 3,062 |
| Claimed / settled amount | ₹11.05 Cr / ₹10.57 Cr |
| Labour claimed / settled | ₹2.76 Cr / ₹2.41 Cr |
| Pending recovery | ₹48.09 L |
| PDI DMS open job cards | 195 (195 without warranty submission) |
| Settlement import lines | 17,041 |

Full machine-readable reconciliation: `WARRANTY_DASHBOARD_RECONCILIATION_2026-12-11.json`

## Source reconciliation (seven imports + SPL + DMS)

| Check | Result |
|---|---|
| Workflow row parity (1 DB row → 1 claim per import row) | **OK** |
| Breakdown ↔ overview totals | **OK** (floating-point deltas &lt; ₹0.01) |
| Seven warranty tables × branch row counts | **OK** (Ajmer Road + Sitapura; Tonk/Shahpura **0 rows** in current imports) |
| SPL `warranty_spl_codes_data` | 802 lines → 646 PDI/Rusting/Loaner aggregates; 646 supplemental claims when no workflow PDI/Rusting/Loaner row |
| Part WC classification | Tyre **49**, Battery **19**, remainder → Warranty/Extended via `claim_category` + text heuristics (`complaint_desc`, `product_name`) |
| AMC excluded from rollup | **1,794** claims in register/issues |
| Claim settlement table | 17,041 lines on Recovery tab (not double-counted in claim rollup) |
| PDI open job cards | `open_job_cards` **195** open PDI (`sr_type=PDI`, `closed_date_time` null), separate from claim rollup |

## PDI Open Job Card Report

- **Authority:** `public.open_job_cards` (DMS), not warranty imports alone.
- **Grain:** one row per open PDI job card.
- **Submission status:** links warranty PDI claims + SPL 980004 by normalized job-card key (`2627-XXXXXX`).
- **Export:** Excel on PDI tab.
- **Excluded** from ten-type warranty claim KPI totals (separate operational population per proposal §13).

## KPI / table navigation verification

Automated logic: `applyDrillFilter` + `openDrill()` → Claim register with active drill chip and row set.

| UI control | Expected register filter | Verified in code |
|---|---|---|
| Total claims KPI | All rollup claims | Yes |
| Open claims KPI | `ALL_OPEN` | Yes |
| Settled claims KPI | `reportingStatus=settled` | Yes |
| Claimed / settled amount KPIs | Metric filter on amount &gt; 0 | Yes |
| Type breakdown counts | `claimType` + optional status column | Yes |
| Ageing buckets | `ALL_OPEN` + `ageingBucket` | Yes |
| Open status blocks | `ALL_OPEN` + status | Yes |
| Branch performance cells | `branch` + optional status | Yes |
| Recovery KPIs | pending / rejected / approved / settled | Yes |
| PDI linked claim | Register search on job card + PDI type | Yes |
| Excel export | Same rows as filtered register | Yes (client export) |

**Your participation:** sign in → click each Overview KPI and one cell per breakdown column → confirm register row counts match KPI numbers for the same branch/period filters.

## Branch permissions & filters

- Reuses `ReportsPage` branch + fuel filters → `effectiveBranchFilter` (same as other warranty reports).
- Data scope enforced by Supabase finance RLS; dashboard does not bypass dealer scope.
- **Tonk / Shahpura:** filter options exist; current warranty imports contain **no** Tonk/Shahpura rows (Issues tab shows coverage only).

## UI vs approved PNG

| PNG element | Implementation |
|---|---|
| Hero + TECHWHEELS SERVICE + title/subtitle | `.wty-dash-hero` gradient header |
| Five KPI cards | `.wty-dash-kpis` five-column grid |
| Labour claimed vs settled banner | `.wty-dash-labour` + progress bar |
| Claim type breakdown table (10 + PDI link row) | Full table + row 11 button → PDI tab |
| Ageing bars + open status blocks | Split section |
| Claim register preview | Bottom overview table |
| Six tabs | Toolbar tabs |

Minor deviation: hero uses brand gradient (no stock photo asset in repo).

## Browser verification

| Step | Agent | You |
|---|---|---|
| Staff login | Blocked (no credentials in repo) | **Sign in** at app/reports |
| Dashboard load + screenshots | — | **Capture** Overview + PDI tab after login |
| Drill-down spot check | Code verified | **Confirm** register counts vs KPIs |
| Production URL after deploy | Can re-check route exists | **Confirm** Vercel build |

## Genuinely unresolved limitations

1. **Tonk / Shahpura warranty imports:** zero rows today; branch tiles show 0 until imports include those branches.  
2. **Average settlement duration:** not implemented (no authoritative approval→payment timeline join).  
3. **Historical as-of reporting:** current snapshot only; period filter is lodged-date basis.  
4. **Tyre/Battery without text match:** Part WC rows classify to Warranty/Extended via `claim_category`, not left unmapped.  
5. **Screenshots in this report:** harness JSON + tables only until you provide an authenticated session or captures.

## Files

- `src/lib/warranty/dashboardModel.ts`
- `src/pages/reports/warranty/WarrantyDashboardReport.tsx`
- `scripts/warranty-dashboard.harness.ts`
- `src/App.css`, `src/pages/reports/warranty/index.ts`, `src/pages/reports/types.ts`, `package.json`

## Commands

```bash
npm run build
npm run test:warranty-dashboard   # writes reconciliation JSON
npm run test:report-catalogue
```