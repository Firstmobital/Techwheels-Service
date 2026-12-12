# WARRANTY-001 — production closure report (2026-12-12)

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

## 4. PDI open job cards — upload / feed

| Item | Detail |
|------|--------|
| **Upload page** | `/import` → **PSF Revenue Report (DMS)** (`psf_revenue_dms`) or operational DMS pipelines that maintain `open_job_cards` (not a separate warranty upload) |
| **Category / tab** | Import Data → revenue / DMS group (not Warranty Report group) |
| **Source report** | DMS open job card export (includes `sr_type`, `closed_date_time`, chassis, assignee) |
| **Table** | `open_job_cards` (`sr_type = PDI`, `closed_date_time IS NULL` for open) |
| **Identity** | Unique (`job_card_number`, `branch`) |
| **Repeat upload** | Upsert / sync via existing PSF DMS batch RPC (`run_psf_revenue_dms_import_batch`; `p_sync_job_cards` when enabled on server) |
| **Latest evidence** | **195** open PDI cards in production (2026-12-12) |

No second PDI-only upload required when DMS open job card feed already contains PDI `sr_type` rows.

## 5. PDI claims — upload / feed

| Item | Detail |
|------|--------|
| **Primary claim lines** | `/import` → Warranty Report → **Claim-Settlement-Report** (`warranty_claim_settlement_report_data`) |
| **SPL derivation** | Edge `warranty-spl-labour-sync` rebuilds `warranty_spl_codes_data` including job code **980004** (PDI) |
| **WC path (if used)** | `/import` → **WC** (`warranty_wc_data`) — requires `claim_category` or `prowac_no` consistent with `classifyWorkflowClaim` PDI rules |
| **Production gap** | WC upload does not currently carry PDI flags; management must confirm WC report columns if PDI claims should appear from WC |

## 6–7. Implementation summary (this closure)

- **PDI open job cards tab:** KPI strip (outstanding, opened-in-period, ageing buckets 0 / 1–3 / 4–7 / >7), branch×portal split, searchable register, export; Overview clickable KPI.
- **Portal authority:** `resolveWarrantyPortal` — **no silent PV default**; `UNKNOWN` excluded from PV/EV filters.
- **Settlement amounts:** `enrichClaimsWithSettlementLines` matches posted settlement-report lines by `branch|portal|jobCardKey`; operational “settled” without lines flagged `settlementEvidenceMissing`.

## 8. Financial reconciliation

- Workflow rows no longer copy `claimedAmount` into `settledAmount` solely from operational status when enrichment runs (amounts default to **0** until settlement lines match).
- SPL-only claims continue to use posting document + SPL amounts.
- Issues tab surfaces **settlement evidence gaps** count.

## 9. Filter reconciliation (Dec 2026, service_date / lodged rules)

FSB unique SR in period: **402** (see §2). PDI open job cards are **operational** (branch×portal filters apply; not period-limited for outstanding).

## 10. Validation

```bash
npm run test:warranty-dashboard-filters
npm run test:warranty-fsb-reporting
npm run build
```

## 11. UI verification

Authenticated production UI not exercised in this run. Manual checks:

1. `/reports/warranty/warranty-dashboard` — Overview PDI KPI ≈ **195** open (All Branches, any date).
2. PDI tab — buckets sum to outstanding; export opens.
3. Claim type PDI — switch date to **All Dates** or custom May–Aug 2026 → expect SPL-backed PDI claims (≤4).
4. FSB this month — **402** unique claims after refresh.

## 12. Blockers

- WC PDI classification requires source column evidence from management (0 matching rows today).
- FSB ↔ settlement matching uses job card / SR keys; weak matches remain unenriched (flagged).
- Historical closed PDI job cards depend on DMS `closed_date_time` — no separate warranty closure archive.