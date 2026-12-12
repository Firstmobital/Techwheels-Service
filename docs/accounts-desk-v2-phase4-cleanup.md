# Accounts desk v2 — Phase 4: clean-up report

Branch `feature/accounts-desk-v2`. Status: **not applied to production.**

## What it is

A read-only list of existing mechanical job cards and payment lines that don't fit the v2 rules, each with a suggested action. Nothing is changed automatically: every fix goes through the normal screens (void + recapture, invoice number, No-charge reason, credit request), so it is audited like any other change.

| Where | What |
|---|---|
| `supabase/migrations/20261216100000_accounts_desk_v2_cleanup_report.sql` | `accounts_cleanup_report()`: SECURITY DEFINER, `accounts_can_access()` required, not executable by anon. |
| `supabase/reports/accounts_desk_v2_cleanup_preapply.sql` | The same report as a plain SELECT for production **before** the v2 migrations, mapping the old data the way the Phase 2 backfill will. |
| Accounts → Audit log → **Clean-up report (CSV)** | Downloads every row (read in pages of 1,000) as `accounts-cleanup-<date>.csv`, UTF-8 with BOM so Excel shows ₹. |
| `supabase/tests/accounts_desk/40_cleanup_report.test.sql` | 20 checks, all passing. |

Reused: `exportToCSV` helpers in `src/lib/exportUtils.ts`, the status inputs from Phase 2 (`accounts_settings`, `desk_status`, `accounts_gatepasses`, credit requests), and the old rule functions from the baseline (`accounts_mechanical_keep_on_credit_valid`) for the pre-apply version. The phone number is deliberately not in the report.

## Categories

The report has one row per job card, except the two line categories, which have one row per payment line.

| Category | Rule |
|---|---|
| `received_over_billed` | received (excluding round-off and voided lines) − billed ≥ ₹1 |
| `received_over_billed_paisa` | 0 < received − billed < ₹1 |
| `money_no_invoice_number` | received > 0 and no invoice number |
| `zero_bill_no_reason` | billed = ₹0 and no No-charge reason |
| `gatepass_gap_over_limit` | billed > 0, gap > new limit (2% / ₹500), no approved credit, **and** either a gatepass is out or the old rule allowed one (billed − received − old DISCOUNT lines ≤ 2% of billed, including fully "paid") |
| `round_off_not_booked` | 0 < gap ≤ limit and the round-off booked < gap |
| `legacy_payment_line` | a line with mode `legacy` (old "other") |
| `missing_reference` | a UPI / card / NEFT / cheque line with no reference |

Columns:
- Category, label, suggested action.
- JC, VRN, SA, mark-done date (IST).
- Invoice number and date.
- Billed, received, round-off, gap, limit.
- Desk status, gatepass number and date.
- For line rows: line id, date, mode, original mode, amount, reference, posted by.
- A one-line detail.

## Production today (read-only SELECT, 2026-12-12, pre-apply version)

| Category | Rows | Job cards | Amount |
|---|---|---|---|
| Received more than billed (≥ ₹1) | 243 | 243 | ₹12,32,623 over in total |
| Money received, no invoice number | 75 | 75 | |
| Gap above new round-off limit | 29 | 29 | ₹7,668 gap in total |
| Billed ₹0, no No-charge reason | 872 | 872 | |
| Non-cash line without reference | 22 | 22 | ₹2,95,655 in lines |
| Legacy payment line ("other") | 227 | 225 | ₹1,86,267 in lines |
| Round-off not booked | 17 | 17 | |
| Received more than billed (under ₹1) | 219 | 219 | ₹64 over in total |

The mark-done dates run from 2026-08-22 to 2026-12-12.

Findings:
- **RJ60CG3332** (JC-MBTPLT-JP2-2627-009953): billed ₹9,768, one card line of ₹2,31,996. This looks like a typing slip and is listed under "Received more than billed". Most of the ₹12.3 lakh comes from a few lines like this.
- **RJ14UJ8848** (JC-MBTPLT-JP1-2627-010856): ₹38,620 received by bank against a ₹38,620 bill, but no invoice number. Listed under "Money received, no invoice number".
- **All 29 "gap above new limit" job cards come from DISCOUNT lines larger than 2% of the bill.**
  - The old screen counted any DISCOUNT line as paid.
  - The backfill turns these lines into round-off lines, so after go-live these job cards show as **Part paid** until fixed.
  - All 29 bills are under ₹25,000, so the ₹500 cap is not the cause; the discount itself was over 2%.
  - None of them has a gatepass yet.
  - The new process has no separate "discount" line. A discount larger than the limit belongs on the DMS bill.
- None of the 6 gatepasses already issued is in the report.
- The 872 ₹0 bills are every ₹0 bill so far: the No-charge reason only exists from v2 onwards. SAs can work through them in Service Advisor, or Accounts can agree a bulk reason with you. This would be a separate, audited migration; I have not written one.

## Checks

- `40_cleanup_report.test.sql`: one fixture per category; ₹0 with a reason, a fully paid case and a voided legacy line are not listed; an approved credit removes a job card from the gatepass list; Accounts view can run it; no-access is refused; anon has no EXECUTE. 20/20 pass. `30_process_rpcs` is unchanged.
- Local (12k synthetic rows): the RPC takes about 70 ms. Through the built app as the accounts user, the button downloaded 2,021 rows in 3 pages, matching the SQL count, with no console errors.
- The pre-apply SQL ran on production through the read-only SELECT path (numbers above) and also runs on the local post-migration database.
