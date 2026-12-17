# WARRANTY-001 — production closure report (2026-12-12)

## 10. WC report import — production verification (2026-12-15) — CLOSED

| Item | Result |
|------|--------|
| Deploy | GitHub `main` **d82a85b3** live on Vercel (`ImportPage-aoJBSWEZ.js`, 2026-12-15 ~06:53 UTC) |
| Upload path | Authenticated double-upload of Dec WC export: **no** `ON CONFLICT … second time` error; **803** rows stable; **1** duplicate line in file tolerated |
| Import UI | WC card shows persisted **rows in DB (all slots)** + **Last** after refresh (see `WARRANTY_WC_IMPORT_PROD_VERIFY_2026-12-15.json`) |
| Other warranty tables | Unchanged counts on Part WC, Claim-Settlement, FSB |
| Dashboard | Dec 2026 period + branch/EV filters; data keyed off `warranty_wc_data` / `pcr_creation_date` |
| Ajmer EV | No data yet — operational upload follow-up only |

Evidence JSON: `evidence/WARRANTY_WC_IMPORT_PROD_VERIFY_2026-12-15.json`

## 1. Preserved local work

Prior TR-045 / TR-046 work (Reports shell global filters, FSB `service_date` reporting, dashboard scope decoder, harnesses) remains on `main`. This closure adds PDI operational reporting, portal/settlement corrections, and reconciliation evidence without duplicating filter or FSB date logic.

## 2. FSB 401 vs 402 (1–12 Dec 2026)

| Metric | Prior evidence (2026-12-12 AM) | Current production |
|--------|----------------------------------|-------------------|
| Raw rows (parsable `service_date` in range) | 556 | **564** (+8 rows from later imports) |
| Unique SR (`branch`+`portal`+normalized `sr`) | **401** | **402** (+1 new unique SR) |
| Missing `sr` in period | 0 | 0 |

**Conclusion:** The one-count gap was **not** an application dedupe bug vs SQL. Both engines use the same business key (`upper(regexp_replace(sr,'\\s+','','g'))` / `normalizeFsbBusinessClaimKey`). Counts diverged because **production data changed** between reconciliations (8 duplicate SR rows + 1 new SR). Authoritative dashboard count for the window is **402** unique FSB claims after `dedupeFsbRollupClaims`.

## 3. PDI zero on claim breakdown — root cause

| Source | Production evidence |
|--------|---------------------|
| `warranty_wc_data` | **10,415** rows; **0** with `claim_category` containing PDI or `prowac_no` prefix `PD` |
| `warranty_spl_codes_data` job `980004` | **4** lines (May–Aug 2026 invoice dates) |
| `open_job_cards` `sr_type=PDI`, open | **195** (Sitapura PV **129**, Sitapura EV **66**) |

**Why dashboard shows PDI claims = 0 with default “This Month” (Dec 2026):** No PDI-classified WC rows; SPL PDI lines fall outside December reporting period. **Not a merge/filter defect** for the default period.

**Correction applied:** SPL ↔ WC de-duplication now uses normalized `warrantyJobCardKey()` so the same physical job card cannot appear twice when formats differ (`2627-004377` vs full DMS string).

## 4. PDI open job cards — upload / feed (verified)

**There is no Import Data card for `open_job_cards` in `ImportPage.tsx` today.**

| Item | Verified detail |
|------|-----------------|
| **Operational load path** | `public.open_job_cards_import_staging` → upsert script `scripts/08_import_open_job_cards_3_sheets_and_backfill_reception.sql` (Supabase SQL Editor / DBA runbook) |
| **Required branch values** | `Ajmer Road` \| `Sitapura PV` \| `Sitapura EV` |
| **Staging headers** | `branch`, `job_card_number`, `status`, `vehicle_registration_number`, `created_date_time`, `closed_date_time`, `completed_date_time`, `chassis_number`, `sr_type`, `sr_assigned_to`, `parent_product_line`, `product_line`, … (see script §A) |
| **Formats** | Excel/CSV loaded into staging (manual); not the warranty `.xlsx` WC template |
| **Production table** | `open_job_cards`; unique (`job_card_number`, `branch`) |
| **Open PDI rule** | `upper(trim(sr_type)) = 'PDI'` AND `closed_date_time IS NULL` (cancelled/closed excluded) |
| **PSF Revenue DMS import** | Writes `psf_revenue_dms` only; Import page calls `run_psf_revenue_dms_import_batch` with **`p_sync_job_cards: false`** — does **not** refresh `open_job_cards` in current web upload path |
| **Latest prod evidence** | **195** open PDI (**PV 129**, **EV 66**); `max(updated_at)` on table **2026-05-23** — operational feed is stale but open population persists |

**Management action:** Confirm the live DMS “open job card” export cadence and whether to add an Import-page card (reuse staging upsert) or enable server `p_sync_job_cards` with a documented open-JC source.

## 5. PDI claims — upload / feed (verified)

| Item | Verified detail |
|------|-----------------|
| **Settled / posted lines** | `/import` → Warranty Report → **Claim-Settlement-Report** → `warranty_claim_settlement_report_data` |
| **Post-upload sync** | `warranty-spl-labour-sync` edge (triggered from Import page) → `warranty_spl_codes_data` incl. job code **980004** (PDI) |
| **SPL PDI in prod** | **4** rows, **3** distinct job cards (one JC has two SAP claim lines) |
| **WC official PDI flags** | **0** rows with `claim_category` ∋ PDI or `prowac` prefix `PD` |
| **WC PDI-adjacent** | **37** rows with `complaint_desc` ∋ “pdi” (all operational **Settled**) — **not** classified as PDI under current WARRANTY-001 rules (no invented mapping) |
| **Pre-settlement PDI claims** | **Not demonstrated** in production data beyond open job cards + WC workflow rows; settlement-only SPL cannot represent open/submitted PDI until lodged in WC or a confirmed manufacturer PDI claim report is uploaded |

**Management:** Provide sample **WC** or **manufacturer PDI claim** export showing the column(s) used for PDI identity (equivalent to `PD` prowac / PDI category). Do not assume four historical SPL lines equal full PDI claim coverage.

## 6–7. Implementation summary (this closure)

- **PDI open job cards tab:** KPI strip (outstanding, opened-in-period, ageing buckets 0 / 1–3 / 4–7 / >7), branch×portal split, searchable register, export; Overview clickable KPI.
- **Portal authority:** `resolveWarrantyPortal` — **no silent PV default**; `UNKNOWN` excluded from PV/EV filters.
- **Settlement amounts:** `enrichClaimsWithSettlementLines` matches posted settlement-report lines by `branch|portal|jobCardKey`; operational “settled” without lines flagged `settlementEvidenceMissing`.

## 8. Financial reconciliation (production DB, 2026-12-12)

**Settlement report (`warranty_claim_settlement_report_data`):**

| Metric | Value |
|--------|------:|
| Total lines | 17,640 |
| Posted lines (`posting_document_number` not blank/0) | 7,656 |
| Sum posted line amounts (NDP+labour+SPL+misc, JSONB) | ₹41,284,499.88 |
| Sum all line amounts | ₹54,959,871.49 |

**Dashboard behaviour after `0fc60de2` (post-merge):** workflow `settledAmount` from posted settlement lines only; gaps flagged `settlementEvidenceMissing`. **Pre-merge production UI** still shows equal claimed/settled on some KPIs (e.g. ₹6.40L / ₹6.40L this month) — confirm after deploy.

**Settlement ↔ job card:** **1,742** posted-line groups share the same normalized job card key (multiple settlement lines per JC — enrichment **sums** lines for that key; risk if two unrelated claims share a JC).

**UNKNOWN portal:** **0** FSB/WC rows with `portal` ∉ {PV, EV} — no silent PV mislabel at DB column level.

## 9. Filter reconciliation (Dec 2026, service_date / lodged rules)

**FSB nine filter combos (SQL unique SR, service_date 1–12 Dec 2026):**

| Combo | Count |
|-------|------:|
| ALL_ALL / ALL_PV / Sitapura_ALL / Sitapura_PV | 402 |
| ALL_EV / Sitapura_EV / Ajmer_* | 0 |

PDI open job cards: branch×portal filter only for outstanding (**195** total).

**Production UI note:** “This month” label showed **2026-11-30–2026-12-11** and FSB breakdown **404** (vs SQL **402** for calendar 1–12) — verify `getDateRangeBounds` inclusive end after merge; recalc live, do not force SQL window.

## 10. Validation

```bash
npm run test:warranty-dashboard-filters
npm run test:warranty-fsb-reporting
npm run build
```

## 11. Publication status (2026-12-12)

| Step | Status |
|------|--------|
| Commit | `0fc60de2` on local `main` |
| Remote branch | `warranty-001-publication-2026-12-12` pushed to GitHub |
| `origin/main` merge | **Pending** — open PR: https://github.com/Firstmobital/Techwheels-Service/compare/main...warranty-001-publication-2026-12-12 |
| `publish:ready` | **READY** (after `node scripts/repo_change_impact.mjs --range origin/main..HEAD`) |
| Vercel | Deploy follows `main` merge (not yet on `0fc60de2` at time of UI check) |

## 12. Production UI verification (partial, authenticated)

**URL:** https://techwheels-service.vercel.app/reports/warranty/warranty-dashboard

| Check | Result |
|-------|--------|
| PDI open job cards tab | **195** outstanding — matches DB (screenshot `page-2026-12-12T06-53-06-757Z.png` follow-up tab) |
| Overview PDI KPI (pre-merge build) | **0** — enhanced Overview KPI ships with `0fc60de2` |
| FSB this month (UI) | **404** in breakdown — reconcile date window vs SQL **402** |
| Global filters visible | All branches / All vehicles / This month in hero text |
| PDI claims this month | **0** (expected) |

**Post-merge manual steps:** merge PR → wait Vercel → refresh dashboard → confirm Issues tab settlement-evidence count; All Dates → PDI claims ≤4; Overview PDI KPI **195**; FSB unique SR recalculated for displayed period.

## 13. Blockers (material)

- **Publication:** PR merge to `main` required (protected branch; `gh` CLI not authenticated in agent environment).
- **PDI claims coverage:** Settlement-only SPL (`4` lines) + **0** WC PDI-flagged rows; **37** WC rows need business rule before reclassification.
- **Open job card feed:** No web Import card; last `open_job_cards.updated_at` **May 2026** — operational refresh process undefined in app UI.
- **Financial UI:** Full settlement enrichment verification blocked until `0fc60de2` is deployed.
## 14. Follow-up release (2026-12-12 PM) — management items: visible filters + PDI imports

**Filters (Task 1).** Root cause of "filters not visible": `ReportsPage` renders the warranty category through an early return that never passed `globalFiltersSlot`. Both render paths now share one `ReportFiltersPanel` (same state and scope decoder). Production shows Date (This Month, Last Month, This FY, Last FY, All Dates, Custom Range), EV/PV (All, EV, PV) and Branch (All Branches, Sitapura, Ajmer Road) directly under the heading. The closed/invoice "Filter By" selector is hidden for this report; FSB stays on service date only.

**PDI imports (Task 2).** Import → Warranty Reports shows two always-visible cards:

| Upload | Target | Source verified | Key / repeat safety |
|--------|--------|-----------------|---------------------|
| PDI Open Job Cards | `open_job_cards` (PDI rows only) → dashboard "PDI open job cards" | Tata OJC export (`JC FM 20.08.26.xlsx`, sheet PDI): `JC #`, `SR #`, `Service Type`, `Job Card Created Date`, `Job Card Closed Date`, `Division`, `Registration No`, `Chassis No`, `PPL`, `Assigned To`, `JC Open Days`, `Sale Date`, `KMs Run`; DMS export headers via existing mapper | upsert on (`job_card_number`, `branch`); branch from Division dealer code (3000840 / 500A840 / 3001440) or JC prefix (JP1 / JP2 / FQ7), both verified on production rows |
| PDI Claim Data | `warranty_pdi_claim_data` (DBL-0203) → dashboard PDI claim type | **Superseded 2026-12-12:** the Prowac-layout gate (Job Card No + Claim Status) was wrong. The permanent source is the Tata PDI claim report (SR #, Chassis Number, invoice details, Claim Status, SR Status); see WARRANTY-001 plan "PDI Claim Data permanent source format" | SR # within branch + portal; upsert on (`branch`, `portal`, `source_row_hash`); blanks never erase stored values; not linked to WC / open job cards / settlement |

Excel date cells are converted from serials as IST wall-clock time (reader `Date` conversion drifts ~11 s for Asia/Kolkata).

**Verification (production DB, transaction rolled back):** the real OJC file → 47 PDI rows (Sitapura EV), 4 already present; open PDI 195 → 238 (+43); same file again → 238 (no duplicates); `JC-MbtPlt-JP2-2526-003438` created 2025-09-16 18:51:34 IST exactly as in the file. Synthetic PDI claim upload → 1 row; re-upload with new status → still 1 row, status updated, portal EV, linked to its open job card. After rollback: 195 open PDI, 0 PDI claims.

**Open items for management:** (1) ~~a sample PDI claim export~~ resolved 2026-12-12: the PDI claim report (`output (58).csv`) is the approved permanent format; `EPDI DATA.xlsx` (chassis / PDI dates) is not claim data. (2) A current OJC export. The August 2026 sample was used only for verification and has not been loaded. (3) The OJC file lists open job cards only, so PDI job cards that closed since the last upload stay open until a file with their closed date (or the DMS export) is uploaded.
