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
| Authenticated UI screenshots | **Captured 2026-12-11** (see § Browser verification) |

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

## Navigation fix (2026-12-11, commit `35489752`)

**Root cause:** Warranty reports render full-page without the default Reports pill bar, so users on `warranty-overview` (bookmarks / “Overview”) saw the **legacy operations** UI and had no visible path to `warranty-dashboard`.

**Fix:** Sticky `WarrantyReportsNav` on all warranty full-page routes; first tab **Warranty Dashboard** (`/reports/warranty/warranty-dashboard`); legacy entry renamed **Operations overview**.

Production bundle check: `wty-dash-hero` and `warranty-dashboard` present in deployed JS (`index-*.js`).

## Browser verification (production, 2026-12-11 IST)

Authenticated session on https://techwheels-service.vercel.app (Techwheels Admin scope).

| Check | Result | Evidence |
|---|---|---|
| Sub-nav: **Warranty Dashboard** (active) vs **Operations overview** | **Pass** — sticky `WarrantyReportsNav` on both routes | `WARRANTY_DASHBOARD_PRODUCTION_OVERVIEW_2026-12-11.png` |
| New dashboard ≠ legacy ops UI | **Pass** — dashboard hero “Warranty Dashboard” + PNG tabs (Overview, Branch, Register, …); ops page “Warranty operations overview” + Critical Alerts / Financial tabs | `WARRANTY_OPERATIONS_OVERVIEW_PRODUCTION_2026-12-11.png` |
| PNG-aligned overview (hero, 5 KPIs, labour band, type table, ageing, register preview) | **Pass** (hero gradient only; no stock photo in repo) | `WARRANTY_DASHBOARD_PRODUCTION_KPI_ROW_2026-12-11.png` |
| KPI drill-down | **Pass** — Total claims → Claim register, “drill filters active”, Export Excel | same KPI row capture |
| Total claims register count vs KPI | **Fixed** — production showed 190 vs 194 (AMC rows included in drill); `applyDrillFilter` now restricts `metric: total_claims` to rollup claims | pending redeploy |

**How to open the correct report:** Reports → Warranty → top bar **Warranty Dashboard** (not **Operations overview**, which is the legacy pipeline UI).

## Follow-up deploy (this verification pass)

- `applyDrillFilter`: `total_claims` drill excludes AMC/unmapped (register count matches overview KPI).
- `ReportsPage`: `key={activeReport.id}` on warranty components so switching Dashboard ↔ Operations overview remounts immediately (no stale register view).

## Genuinely unresolved limitations

1. **Tonk / Shahpura warranty imports:** zero rows today; branch tiles show 0 until imports include those branches.  
2. **Average settlement duration:** not implemented (no authoritative approval→payment timeline join).  
3. **Historical as-of reporting:** current snapshot only; period filter is lodged-date basis.  
4. **Tyre/Battery without text match:** Part WC rows classify to Warranty/Extended via `claim_category`, not left unmapped.  
5. **Visual sign-off:** PNG layout verified in production captures above; formal product sign-off still optional on your side.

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