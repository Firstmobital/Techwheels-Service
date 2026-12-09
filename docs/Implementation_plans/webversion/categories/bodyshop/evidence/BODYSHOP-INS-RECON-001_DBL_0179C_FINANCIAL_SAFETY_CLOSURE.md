# DBL-0179c/d — Financial safety closure

**Date:** 2026-12-09  
**Ledger:** DBL-0179c (VERIFIED), DBL-0179d (VERIFIED)

## Root cause

`sum_insurance_recon_engine_extracted_component` counted mailbox `extracted_payment.tds_inr` **in addition to** postable `payment_advisory.tds_inr`, inflating `bodyshop_recon_advised_components` and auto-sync targets. MAIN dedup (0179b) did not cover TDS-only corroboration rows.

## Engine fix (live)

| Migration | Behaviour |
|-----------|-----------|
| **0179c** | First TDS stack suppressor |
| **0179d** | `insurance_recon_mailbox_extract_corroborates_advisory` — UTR match, same Gmail id, payment_date match, or **single postable advice tranche** on the key |

Dot **must continue** ingesting all communications with full `extracted_payment` (including repeated TDS). Dedup remains **engine-only**.

## Population impact (prod audit)

| Metric | Value |
|--------|-------|
| Keys with inflated TDS (adv + extract stack) | **3** (only batch cohort) |
| Aggregate engine excess | **₹1,984.40** |
| MAIN extract+advisory stack | **0** |

## Ledger (pending approval)

See `BODYSHOP-INS-RECON-001_DBL_0179C_LEDGER_CORRECTION_PLAN.md`.  
Apply: `supabase/sql_governed/20261209210000_DBL_0179c_ledger_correction_APPROVAL_REQUIRED.sql` **after** Accounts + Admin sign-off.

## `sync_bodyshop_insurance_recon_interpreted_keys`

**Not ledger-safe before 0179d.** From 0179d: batch sets `bodyshop.insurance_recon_skip_auto_sync=1`, refreshes matcher/KPI only, returns `auto_sync: skipped`.

## GO status

| Gate | Status |
|------|--------|
| Engine targets | **GO** |
| Dot capture | **GO** (all facts) |
| Bulk interpreted-keys refresh | **GO** (0179d) |
| Ledger vs insurer evidence | **NO-GO** until governed reversal approved |
| Dot monitoring + historical recovery | **CONDITIONAL GO** after ledger approval |