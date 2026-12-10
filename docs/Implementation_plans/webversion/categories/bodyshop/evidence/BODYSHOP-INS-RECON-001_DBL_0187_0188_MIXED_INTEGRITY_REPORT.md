# BODYSHOP-INS-RECON-001 — DBL-0187 / DBL-0188 mixed integrity, matcher refresh, reference backfill

**Date:** 2026-12-10  
**Scope:** Engine only. Dot, Gmail extraction, ingestion payloads, `excluded_from_post`, AR/outstanding authorities unchanged.

## A. Confirmed defects and root causes

| Defect | Root cause |
|--------|------------|
| Mixed-advisory integrity false `gst_double_count_risk` | `insurance_recon_advised_net_inr_for_integrity` summed only postable `net_inr`; excluded partial MAIN (DBL-0183) omitted when postable GST/MAIN tranche also present. |
| 163 stale integrity flags | DBL-0186 refresh scoped to partial-only/no-postable cohort (~120 keys). Mixed and other `gst_risk` keys retained cached flags though live compare reconciled. |
| P2 Royal-style MAIN+TDS over-count (e.g. `Royal Sundaram\|PT01050332`) | Postable MAIN row `net_inr` equals `mail_do_inr` (gross before TDS split); compare must use net−TDS for those rows, not raw `net_inr`. |
| 113 OK claims: UTR resolved, empty MAIN `reference` | Append-only `bodyshop_settlement_lines` blocked direct UPDATE; backfill RPC had no governed trigger waiver. |
| 73 REF_MISSING unchanged | 69: no advisory UTR in evidence; 4: `Bank advice only` excluded rows — correctly not admitted under partial authority. |

## B. Authorities extended

- `insurance_recon_advised_net_inr_for_integrity` (DBL-0187 mixed; DBL-0188 `insurance_recon_postable_net_inr_for_integrity`)
- `refresh_insurance_recon_stale_integrity_population`, `refresh_insurance_recon_gst_risk_population`
- `insurance_recon_integrity_live_matches_cached`
- `bodyshop_insurance_recon_backfill_main_line_reference`
- `prevent_bodyshop_settlement_line_mutation` (session `bodyshop.settlement_reference_backfill=1`, reference-only)

## C. Migrations

| ID | File | Production |
|----|------|------------|
| DBL-0187 | `20261210183500_bodyshop_insurance_recon_mixed_integrity_refresh_DBL_0187.sql` | Applied 2026-12-10 |
| DBL-0188 | `20261210184500_bodyshop_insurance_recon_integrity_ref_backfill_DBL_0188.sql` | Applied 2026-12-10 |

SQL checks: `20261210183000`, `20261210183200`, `20261210183500`, `20261210184500`.

## D. Population counts (identical audit filters)

| Metric | Pre-0187 baseline (audit) | Post-0188 |
|--------|---------------------------|-----------|
| Claim keys | 1,492 | 1,492 |
| Union distinct audit keys | 730 | 731 |
| Mixed postable+excluded PA | 273 | 273 |
| Mixed ∩ gst_risk | 228 | 29 |
| gst_risk total | 500 | 301 |
| Stale (live OK, flag set) | 163 | 0 |
| Mixed compare gap > ₹0.05 | 7 | 0 |
| REF_MISSING | 73 | 73 |
| OK, resolved UTR, empty MAIN ref | 369 | 256 |
| Partial advisory authority stamp | 119 | 290 |
| Excluded-only mail DO | 19 | 21 |

Overlapping categories (e.g. mixed ∩ gst_risk ⊆ gst_risk) reported separately per audit script.

## E–I. Highlights

- **Golden keys:** `ICICI Lombard\MOT18182634`, `Bajaj…2314`, `Tata AIG\|TP20044608`, `Royal Sundaram\|PT01050332` — compare_net = eff_total, no `gst_risk`.
- **Stale:** Full `gst_risk` refresh + stale sweep; recurrence addressed via existing `refresh_insurance_recon_match` after financial evidence changes (DBL-0187 population RPCs).
- **References:** Live backfill **113** updated, **64** skipped (no UTR / not single MAIN). **256** remain (multi-MAIN, no UTR, or not OK).
- **Remaining gst_risk (301):** Classified in audit — genuine advised/DO mismatch (217+70), duplicate evidence (10), residual P2 component (4). Not cleared without evidence.

## J. Financial totals

Posted insurance ledger lines (sums unchanged by metadata backfill): MAIN/GST/TDS totals verified unchanged vs pre-0187 snapshot (reference-only updates).

## K. Financial postings

None. Reference and integrity-flag metadata only.

## L. Validation

- `npx tsx scripts/insurance-recon-partial-authority.harness.ts` — ok  
- `npm run build` — ok  
- `supabase/sql_checks/20261210184500_DBL_0188_integrity_ref_backfill_checks.sql` — pass  

## M. Idempotency

- Re-run `refresh_insurance_recon_gst_risk_population()`: flags stable.  
- Re-run `bodyshop_insurance_recon_backfill_main_line_reference(false)`: eligible 0 (references populated).  

## N. Publication

Git commit + `main` push (this report). Vercel deploy follows push.

## O. Immutable boundaries

Event 3232 `excluded_from_post=true`; Dot/ingest unchanged.

## P. Blockers

- Staff UI login not exercised in this session — interactive Recovery/Gap UI not re-verified.  
- 256 MAIN lines still without reference where multi-MAIN or no resolved UTR.  
- 301 genuine/ambiguous integrity exceptions for operational review.