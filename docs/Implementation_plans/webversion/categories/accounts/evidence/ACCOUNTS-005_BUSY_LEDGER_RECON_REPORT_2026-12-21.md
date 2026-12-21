# ACCOUNTS-005 — BUSY ledger historical reconciliation report (read-only)

**Date:** 2026-12-21  
**Scope:** Compare three BUSY account ledgers vs live Techwheels mechanical + bodyshop payments from **2026-09-02**  
**Production writes:** **Historical confirm applied 2026-12-21** (3,615 vouchers via `accounts_busy_payment_reconciliation_apply`); workflow completion / regular export **not** toggled

---

## Sources

| Ledger file | BUSY account | Mapped mode | Vouchers in file |
|-------------|--------------|-------------|------------------|
| `Comp0044_AccountLedger_CASH AT SITAPURA.xlsx` | CASH AT SITAPURA | cash | 785 |
| `Comp0044_AccountLedger_PHONEPE WALLET 2026-27.xlsx` | PHONEPE WALLET 2026-27 | upi | 2,426 |
| `Comp0044_AccountLedger_SBI CARD SWIPE CCS 760445  (2026-27).xlsx` | SBI CARD SWIPE | card | 491 |

**BUSY side:** **3,702** unique `RApp/*` / `JApp/*` vouchers, **₹3,10,58,588.80** (matches Finance supplied totals).  
**Techwheels side (eligible):** **4,656** payment lines (mechanical **4,191**, bodyshop **465**), **₹3,86,21,309.99** from cutoff.

Matching keys (all required for **exact match**):

1. Voucher number (case-insensitive)  
2. Amount (₹, 2 dp)  
3. Payment mode (ledger file → `cash` / `upi` / `card`)  
4. Date: BUSY ledger **Date** vs Techwheels **effective BUSY export date** (`accounts_busy_payment_mech_line_export_date` / bodyshop `txn_date`)

---

## Summary matrix (BUSY vouchers → category)

| Category | Count | BUSY amount (₹) | Action |
|----------|------:|----------------:|--------|
| **Exact match** | **3,615** | **2,99,33,803.95** | **Proposed** `verified_imported` (pending Finance approval) |
| Amount mismatch | 40 | 6,67,801.51 | Hold — do not confirm |
| Date mismatch | 37 | 3,57,618.00 | Hold — review posting vs export date |
| Mode mismatch | 6 | 57,572.00 | Hold — wrong ledger / mode in app |
| Multi-field mismatch | 1 | 28,077.34 | Hold |
| Unmatched BUSY (no TW line) | 3 | 13,716.00 | Hold — investigate / missing in app |
| **Total BUSY vouchers** | **3,702** | **3,10,58,588.80** | |

**Techwheels lines not appearing in these three ledgers:** **957** lines, **₹70,85,992.30** (not in BUSY extract — may be unposted to these accounts, outside ledger date range, or not yet exported).

---

## Exact matches — proposed historical confirmation

**Count:** 3,615 vouchers · **₹2,99,33,803.95**

By **mode** and **module** (Techwheels source):

| Mode | Module | Count | Amount (₹) |
|------|--------|------:|-----------:|
| cash | mechanical | 746 | 60,47,058.00 |
| cash | bodyshop | 32 | 1,97,143.00 |
| upi | mechanical | 2,239 | 1,70,63,894.20 |
| upi | bodyshop | 121 | 6,10,291.00 |
| card | mechanical | 459 | 58,32,571.75 |
| card | bodyshop | 18 | 1,82,846.00 |

**Application (after approval only):** `accounts_busy_payment_reconciliation_apply` with `p_new_status = 'verified_imported'` and `p_items` = machine list in:

- `local_folder/evidence/ACCOUNTS-005_PROPOSED_VERIFIED_IMPORTED_2026-12-21.json`

Each item: `{ "source_module", "source_line_id" }` — **no** payment-line mutation, **no** export batch fabrication.

**Not authorized in this step:** mark historical reconciliation complete; enable regular pending-export; bulk phrase run unless Finance explicitly approves batch size.

---

## Investigation: `RApp/26-27/0063` and `RApp/26-27/0076` on PhonePe ledger

These are **not** duplicates of `JApp/26-27/0063` / `0076`. BUSY uses separate voucher series:

| Voucher | BUSY (PhonePe) | Techwheels | Match |
|---------|----------------|------------|-------|
| **RApp/26-27/0063** | ₹590 · 2026-09-18 · Siddharth Sharma RJ45CR7006 | Mech line **461** · ₹590 · upi · export 2026-09-18 | **Exact** — in proposed list |
| **RApp/26-27/0076** | ₹2,419 · 2026-09-21 · Vivek Kumar RJ45CN3941 | Mech line **549** · ₹2,419 · upi · export 2026-09-21 | **Exact** — in proposed list |
| JApp/26-27/0063 | ₹3,324 · 2026-09-12 · Arjun Chauhla RJ60CJ6764 | Mech line **130** · ₹3,323.70 · upi | **Amount mismatch** (₹0.30) — **excluded** |
| JApp/26-27/0076 | ₹17,101 · 2026-09-13 · Chanda Mahawar RJ60CE1354 | Mech line **128** · ₹17,100.54 · upi | **Amount mismatch** (₹0.46) — **excluded** |

`RApp` = mechanical receipt series; `JApp` = bodyshop/job-card style series in this BUSY extract. Same numeric suffix does **not** imply same payment.

---

## Disputed / hold list (87 BUSY vouchers)

Full voucher-level rows:  
`local_folder/evidence/ACCOUNTS-005_BUSY_RECON_MISMATCHES_2026-12-21.csv`

**Unmatched BUSY (no Techwheels line):**

| Voucher | Ledger | Amount | BUSY date |
|---------|--------|-------:|-----------|
| RApp/26-27/0276 | cash | ₹10,000 | 2026-10-13 |
| JApp/26-27/1551 | upi | ₹2,046 | 2026-10-25 |
| JApp/26-27/1880 | upi | ₹1,670 | 2026-11-02 |

Notable **amount mismatches** (sample): many UPI `JApp` rows differ by **₹0.01–₹0.50** (BUSY rounded journal vs app amount); larger gaps include e.g. `JApp/26-27/1074` (BUSY ₹29,545.51 vs TW ₹2,94,545.51), `JApp/26-27/1180`, `RApp/26-27/0664` — require Finance judgment before any confirm.

---

## Artifacts (local, not committed by default)

| File | Purpose |
|------|---------|
| `local_folder/evidence/ACCOUNTS-005_BUSY_LEDGER_RECON_2026-12-21.json` | Full JSON + proposed items array |
| `local_folder/evidence/ACCOUNTS-005_PROPOSED_VERIFIED_IMPORTED_2026-12-21.json` | **Approval payload** for `reconciliation_apply` |
| `local_folder/evidence/ACCOUNTS-005_BUSY_RECON_MISMATCHES_2026-12-21.csv` | All non-exact BUSY vouchers |

**Re-run:** Read-only Postgres using repo `.env.local` pooler credentials + Python/openpyxl (same logic as 2026-12-21 agent run).

---

## Production apply (2026-12-21 — Finance approved exact-match list)

| Item | Result |
|------|--------|
| RPC | `accounts_busy_payment_reconciliation_apply` · `verified_imported` · `import_confirmation_kind = historical` |
| Actor | `admin@firstmobital.com` (JWT persona in governed SQL session) |
| Batches | 19 × 200 (+ 15); phrase `CONFIRM HISTORICAL` on batches ≥50 |
| Rows updated | **3,615** |
| `accounts_settings` | Historical **not** marked complete · regular export **off** |
| Payment lines | **Unchanged** (voucher_state + audit only) |

**Still open:** disputed **87** BUSY vouchers; **957** Techwheels lines not in ledger extract — resolve before `admin_complete_historical_reconciliation` / regular export.

## Next step

1. Work disputed rows in `ACCOUNTS-005_BUSY_RECON_MISMATCHES_2026-12-21.csv` (manual confirm/missing only after review).  
2. **Do not** call `admin_complete_historical_reconciliation` or `admin_set_regular_export(true)` until Finance signs off on full historical pass.