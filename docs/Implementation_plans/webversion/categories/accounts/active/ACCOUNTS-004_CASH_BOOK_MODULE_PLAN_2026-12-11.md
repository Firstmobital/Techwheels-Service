# ACCOUNTS-004: Cash Book module

**Classification:** state = implementation, scope = web, intent = active · **Created:** 2026-12-11 · **Status:** IP (code and tests done; migrations NOT applied: waiting for an explicit OK)

## Authorization
On 2026-12-11 the user asked for a Cash Book module under Accounts: a live cash-in-hand balance per service branch (Sitapura first), automatic cash receipts from Accounts, other receipts, expenses, salary and staff advances, bank deposits, reports, and a Tally import. The flows follow the clickable sample artifact "Cash book module". The plan (tables, RPCs, triggers, screens) was approved with these decisions:
- Separate, sequential voucher series per branch, set on a settings page.
- Cut-over: November comes from the Tally import; automatic receipts start on 1 Dec 2026.
- The payroll function changes are approved. An "allowance" staff payment type is added. Imported `STAFF …` lines have no payroll effect.
- Backdated payments are not allowed. Payments, staff payments and deposits post for today only. Other receipts may be dated back to the auto-post date.

Migrations go to production only after a separate explicit OK.

## Design
| Topic | Decision |
|---|---|
| Balance | cash in hand = opening + Σ cash_in − Σ cash_out (`cash_book_cash_in_hand`). Entries are append-only (guard trigger: no DELETE or TRUNCATE; only status/voucher fill via scoped internal helpers) |
| Corrections | Admin / Super Admin only, with a reason. A reversal voucher posts with the opposite side. Entries that come from Accounts can be reversed only through Accounts |
| Auto receipts | AFTER triggers on `accounts_mechanical_payment_lines` (insert/update/delete) and `bodyshop_settlement_lines` (insert/update; customer reversal lines) call one reconciler `cash_book_sync_source`. It handles post, edit (reverse + repost), mode change (reverse), delete (reverse) and late Accounts voucher numbers. Unique live (source_table, source_id). Only for branches with a cash book, on or after `auto_post_from` |
| Backfill | `cash_book_backfill_auto_receipts(branch, from, dry_run)`, admin only. Dry run first. Safe to rerun |
| Vouchers | Per-branch series RCPT / PYMT / CNTR (`RCPT/26-27/SIT/…`), numbered under a row lock. Settings page sets prefix, next number and padding; the next number must be above the highest already used. Auto receipts keep the Accounts voucher (RApp/…) |
| Limits | Payments, staff payments and deposits are blocked when they exceed cash in hand. This is checked in the DB under a per-branch advisory lock. The holding limit (default ₹1,50,000) shows an alert |
| Vehicles | Registration numbers are normalised and validated (`RJ60CD2307`, `26BH6041F`). The number is required for vehicle-related heads, for the "for a vehicle" checkbox, and for receipt sources that need a vehicle. The vehicle master is linked when the number is present. Earlier cash entries for the vehicle are shown as a hint |
| Staff / payroll | All staff cash goes under SALARY & STAFF ADVANCE. An advance creates a `payroll_advances` row with a recovery plan, which payroll deducts. A salary recovery is applied oldest advance first by turning that month's schedule row into "applied by cash book". Payroll's recompute keeps that amount in `advance_deduction`, so net payable matches; finalize does not apply it again; unlock keeps it. A cash return reduces outstanding through `cash_book_advance_allocations`. No advance can be recovered twice. Finalize never applies more than is still outstanding |
| Access | Module `cash_book`. View needs module view plus the user's branch (employee location); post needs modify. Admins see all branches. RLS SELECT only; every write goes through SECURITY DEFINER RPCs that write to `audit_logs` |
| Import | Tally cash-ledger Excel (Date, Type, Vch/Bill No, Account, Debit, Credit, Short Narration; continuation rows joined) is parsed in the browser. `cash_book_import_tally` dry run shows head matching, errors and the closing. The real run requires no errors and a matching closing. Dates must fall in [opening, cut-over) |

## Tasks
| Status | Task |
|---|---|
| ✅ | Migrations `20261211220000` core, `20261211220500` auto receipts, `20261211221000` payroll, `20261211221500` RPCs (DBL-0198, VERIFIED in production 2026-12-11) |
| ✅ | Regression `supabase/sql_checks/regression/cash_book_assertions_DBL_0198.sql` → `cash_book_assertions_ok` on a local restore of the metadata snapshot |
| ✅ | Paired checks `supabase/sql_checks/20261211220000_cash_book_DBL_0198_checks.sql`; rollback `supabase/sql_checks/rollback/cash_book_rollback_DBL_0198.sql`, tested locally (clean removal, payroll bodies restored, re-apply works) |
| ✅ | Web: `/cash-book` (`CashBookPage`, `src/pages/cashbook/*`), API `src/lib/api/cashBook.ts`, helpers `src/lib/cashBook/core.ts`, harness `npm run test:cash-book` |
| ✅ | Payroll recompute (`getAdvanceDeductionForMonth`) counts cash-book recoveries and caps pending instalments at outstanding |
| ✅ | Applied to production 2026-12-11 after explicit OK; checks A–B all true; function parity with the tested build confirmed; DBL-0198 VERIFIED; live triggers posting new Sitapura cash receipts |
| ✅ | Add / remove branches with starting voucher series (DBL-0200 `20261211230000`: `cash_book_create_branch`, `cash_book_delete_branch`, `entry_count` in `cash_book_context`; Settings "+ Add branch" form and "Remove branch" modal). Regression `cash_book_branch_admin_assertions_ok`, checks and rollback tested locally |
| ✅ | DBL-0200 applied to production 2026-12-11 after explicit OK; checks all true; function hashes identical to the tested build; VERIFIED |
| ✅ | Cash to head office (CNTR voucher, account HEAD OFFICE, via `cash_book_post_deposit`; no schema change); home chart removed (2026-12-12) |
| ✅ | Workspace layout (option A): cash strip, docked entry panel, ledger opens on Today (2026-12-12) |
| ⏳ | Refresh the metadata snapshot (`npm run db:backup:metadata` needs DB credentials; not available in the cloud session) |
| ⏳ | Operator: Tally import for Nov 2026 (expected closing ₹66,435) → backfill dry run from 2026-12-01 → post → set voucher series → grant `cash_book` to the cashier; then checks sections C–D |
| ⏳ | Operations: Settings → Tally import of November (expected closing 66,435), then Auto receipts backfill from 2026-12-01 (dry run first; 1–11 Dec = 102 / ₹7,35,789), set the Sitapura RCPT/PYMT/CNTR next numbers, grant `cash_book` to the cashier |
| ✅ | DMS invoice capture for Ajmer Road and Shahpura (DBL-0219 `20261223100000`, 2026-12-14). Owner request 14 Dec 2026: keep Sitapura as it is; Ajmer Road and Shahpura get their own cash book, fed from the daily DMS invoice upload, each branch seeing only its own data ("make this live", push to main and apply DB changes approved). `cash_book_branches.receipt_source` (`accounts` / `dms_capture`); `cash_book_dms_captures` (one live capture per branch + DMS invoice; void with reason, never edited); RPCs `cash_book_dms_invoices`, `cash_book_dms_capture`, `cash_book_dms_void_capture`, `cash_book_set_receipt_source`; the cash part posts an automatic RCPT (branch series) dated the capture day; UPI / card / bank / credit are recorded on the capture only; up to ₹1 round-off; reference required for non-cash; Accounts auto receipts post only to `accounts` branches. Web: "DMS invoice capture" tab and "Pending DMS capture" in the cash strip for DMS branches, receipt source in branch settings. Regression `cash_book_dms_capture_assertions_ok` locally and on production (rolled back); checks all true; function hashes identical to the tested build |
| ✅ | DMS capture period (DBL-0220, 2026-12-14): owner asked to see the whole month's DMS invoices, not only from the start date, without captured ones coming back. Default period = current month; quick This month / Last month / Last 3 months; up to 400 days back; pre-start invoices capturable with an opening-cash warning |
| ⏳ | Operations (admin): Settings → + Add branch "Ajmer Road" and "Shahpura" with opening cash, start date and voucher series, receipts from "DMS invoice sheet"; grant `cash_book` view/modify to each branch cashier, whose employee location must be that branch. Shahpura has no rows in the DMS upload (`psf_revenue_dms`) yet: its invoices appear once the daily sheet includes Shahpura |
| ⏳ | Phase 2: day close |

Mobile parity: no impact. The mobile app does not use payroll advances or the cash book.
