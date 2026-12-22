# ACCOUNTS-005 — BUSY payment export verification evidence

**Date:** 2026-12-21 (pre-production + **production rollout**)  
**Plan:** ACCOUNTS-005  
**Migration:** DBL-0246 (`20261231120000_accounts_busy_payment_export_DBL_0246.sql`)  
**Production project:** `jmdndcphkmaljhwgzqxq` (techwheels-services)

---

## Executive readiness (production rollout)

| Gate | Result |
|------|--------|
| Isolated DB: migration + `sql_checks` + pgTAP | **PASS** — `npm run test:accounts-desk:sql` (25 tests in `50_busy_payment_export`) |
| `npm run build` | **PASS** — 2026-12-21 |
| Production DBL-0246 apply | **PASS** — Supabase MCP `apply_migration` `accounts_busy_payment_export_DBL_0246` (2026-12-21); completed a **partial** prior apply (missing `voucher_flags`, `mech_line_export_date`, delete trigger) via idempotent re-apply of repo SQL |
| Production `sql_checks` | **PASS** — all seven booleans true (see §Production validation) |
| Web on production | **PASS** — `main` @ `cf0cb952` on `origin/main`; Vercel `/accounts` serves ACCOUNTS-005 UI |
| Workflow gates (prod) | **PASS** — `historical_reconciliation_completed_at` NULL; `busy_payment_regular_export_enabled` false; **0** rows with `import_confirmed_at` |
| Payment row integrity | **PASS** — `accounts_mechanical_payment_lines` 5508; `bodyshop_settlement_lines` 4657 (unchanged by DDL-only rollout) |
| Signed-in browser UAT | **PARTIAL** — executive UX simplification (below) **not on production** until next `main` publish |

### **Operational readiness: GO (controlled phase)**

Historical reconciliation is **available** from **2026-09-02** with all vouchers **unreviewed** until Finance verifies. **Regular pending-export** and **bulk historical auto-import** remain **not authorized** (admin gates enforced in DB + UI).

---

## Production migration

| Item | Detail |
|------|--------|
| Operator path | Supabase MCP `apply_migration` (no `SUPABASE_MANAGEMENT_TOKEN` in workspace for `apply-sql-files.mjs`) |
| `schema_migrations` | `20261221152847` — `accounts_busy_payment_export_DBL_0246` |
| Repo file timestamp | `20261231120000` — content source of truth |
| Pre-apply state | Partial objects present (settings cols + core tables + incomplete function set); **3/7** sql_checks false |
| Post-apply state | **7/7** sql_checks true |
| Data mutation | **None** on payment lines; empty `accounts_busy_payment_voucher_state` |

---

## Production validation (sql_checks — 2026-12-21)

| Check | Result |
|-------|--------|
| `settings_regular_export_col` | true |
| `voucher_state_table` | true |
| `export_create_fn` | true |
| `cutoff_date_ok` (`2026-09-02`) | true |
| `voucher_flags_fn` | true |
| `mech_line_export_date_fn` | true |
| `mech_delete_trigger` | true |

**Eligible backlog (indicative):** `accounts_busy_payment_count_unreviewed_eligible(NULL,NULL,NULL)` = **4646**; mechanical cash from cutoff through today ≈ **839** rows (reconciliation list probe).

**RPC timing (service role, no auth gate):** reconciliation list pattern ~360ms / 500 rows; full unreviewed count ~950ms — acceptable for page load; monitor if data grows.

---

## Deployment

| Item | Result |
|------|--------|
| Git | `main` synced with `origin/main` at rollout (`cf0cb952` — Changes by Sohan) |
| Production URL | https://techwheels-service.vercel.app/accounts |
| UI observed | Tabs including **BUSY reconciliation**; default range **From 2026-09-02**; copy states no voucher assumed imported |
| Post-rollout defect | BUSY reconciliation stuck on **Loading…** — `BusyReconciliationTab` / `BusyExportHistoryModal` included unstable `flash` in `useCallback` deps → infinite refetch; **fixed** in source |
| Executive recon UX (2026-12-21) | Select All / Select All Filtered Records / Clear Selection; header master checkbox; cross-page selection + count/amount; bulk status + `CONFIRM HISTORICAL` (≥50); consolidated KPIs (all modes × modules); `.busy-recon` table styling — **deployed** on `main` |
| Ledger workflow DBL-0247 (2026-12-21) | **Export pending vouchers** + **Import BUSY ledger** (Comp0044 account ledgers); server match (voucher + amount + export date + mode); `CONFIRM LEDGER` (≥50); dedupe by file SHA; `import_confirmation_kind = ledger`; pending export excludes confirmed + unreviewed-already-exported; manual grid under **Exception handling** — **prod migration** `20261221171409` · **web on `main`** (`5a2ba447` + governance `74a101f7`) via Vercel Git |
| Busy Export toolbar | Disabled on reconciliation tab (desk sections only) — expected |

---

## Executive UX simplification (2026-12-21, local / pending publish)

### Root cause

ACCOUNTS-005 exposed **preview modals**, **export history**, **batch codes**, and **manual import confirmation** in the Accounts desk UI. Desk export also depended on **`regular_export_allowed`**, which blocked day-to-day export when historical recovery gates were inactive — contrary to prior one-click Excel behaviour.

### Behaviour after change (no DB migration)

| Surface | Before | After |
|---------|--------|-------|
| Accounts desk **Busy Export** | Preview → confirm → history import confirm | **Direct `.xlsx` download**; server batch via `exportScope: desk` always (`regularExportAllowed: false`, `deskOnly: true`) |
| Accounts desk below cases | Preview/history widgets | **Removed** from page wiring |
| BUSY reconciliation | History lists, recovery banners, per-voucher ledger ticks | **Export Pending to BUSY** + **Import BUSY Ledger** only; ledger **auto-applies** exact matches (&lt;50 silent; ≥50 `CONFIRM LEDGER` phrase only) |
| Exceptions | — | Collapsed **Exceptions** details: manual grid for mismatches / bulk repair (unchanged data paths) |

Download does **not** set `verified_imported`; ledger `apply` does. Backend batch numbering, idempotency, voucher flags, and DBL-0246/0247 RPCs unchanged.

### Changed files (simplification)

| File | Change |
|------|--------|
| `src/lib/api/busyDeskPaymentExport.ts` | **New** — desk one-click export + automatic `createBusyPaymentExportBatch` |
| `src/pages/AccountsPage.tsx` | Wire **Busy Export** to desk helper; drop preview/history modals |
| `src/lib/api/busyPendingPaymentExport.ts` | Pending recon export batches always `desk` scope |
| `src/components/accounts/BusyReconWorkflowPanel.tsx` | Two CTAs + KPIs; no batch/history UI |
| `src/components/accounts/BusyLedgerImportModal.tsx` | Auto-reconcile exact matches |
| `src/components/accounts/BusyReconciliationTab.tsx` | Exceptions collapsible; no workflow banner |

Orphan UI (retained, unused): `BusyExportPreviewModal.tsx`, `BusyExportHistoryModal.tsx`.

### Production regression investigation (2026-12-21 evening)

| Finding | Detail |
|---------|--------|
| Deployed web | `main` @ `89356d79` on https://techwheels-service.vercel.app/accounts |
| BUSY simplification vs desk load | **No code path change** to `listMechanicalCasesPage` / `getMechanicalSummary` / bodyshop equivalents in `89356d79` |
| Symptom `TypeError: Failed to fetch` | Browser `fetch()` failure (network / Supabase Data API), not an RPC error string from PostgREST |
| Supabase health (MCP) | **Data API error rate high** (~6.3% 5xx over recent windows) — infra load, not ACCOUNTS-005 UI logic |
| Runtime UAT (authenticated browser) | **PASS** at time of investigation — Mechanical 47 cases, KPI amounts populated; Busy Export after selecting Cash downloads |
| UX defect (confirmed) | Failed load left `mechSummary` null → KPI tiles showed **0** and exports disabled as if empty workshop |
| Fix (pending publish) | Auth-ready gating, one network retry, KPI `…`/`—` when not loaded, error banner + table copy, dynamic import for BUSY export chunk |

### DBL-0250 — Pending export re-download (2026-12-22)

| Item | Detail |
|------|--------|
| Root cause | `accounts_busy_payment_pending_export_eligible` (DBL-0247) excluded `unreviewed` rows with `first_exported_at` set; `export_create` idempotency was **per user** (`created_by` + key), so another exporter created a duplicate batch and the same pending set disappeared from the eligible list after the first download. |
| Fix | **DBL-0250** — drop `first_exported_at` filter from pending eligible; org-wide unique `idempotency_key`; `export_create` returns existing batch for any authorized caller. Web: `recordAndDownloadPendingBusyExport` uses stored batch `row_snapshot` on re-download. |
| Local SQL | **PASS** — `52_busy_payment_pending_redownload.test.sql` + full `npm run test:accounts-desk:sql` |
| Production DB | **APPLIED** — Supabase MCP `accounts_busy_payment_pending_redownload_DBL_0250` + full migration body |
| Web deploy | **Pending** — `busyPendingPaymentExport.ts` on `main` until next publish |

### Validation (simplification)

| Check | Result |
|-------|--------|
| `npm run build` | **PASS** — 2026-12-22 (DBL-0250) |
| `npm run docs:validate:plans` | **PASS** |
| `npm run test:accounts-desk:sql` | **Not re-run** — no SQL changes in this batch |
| Signed-in browser (mech/bs × cash/UPI/card) | **Pending** — requires publish + Finance session |

---

## Authorization boundaries (honored)

| Action | Status |
|--------|--------|
| Production DBL-0246 apply | **Done** (authorized) |
| Web publication | **Done** (`main` on origin); bugfix publish **pending** |
| Bulk historical confirm as imported | **Not done** — requires Finance action + phrase `CONFIRM HISTORICAL` for ≥50 |
| Enable regular pending-export | **Not done** — requires historical complete + zero unreviewed + admin toggle |
| Auto-confirm historical vouchers | **Not implemented** — 0 import confirmations in DB |

---

## Finance UAT still required

1. **Full reconciliation pass** — mechanical + bodyshop × cash/UPI/card from **2026-09-02**; mark verified imported / missing (not bulk without review).
2. **Desk BUSY export** — mechanical + bodyshop × cash/UPI/card; one-click Excel; confirm file opens and voucher rows look correct (no UI batch step).
3. **Recon pending export** — date range + mode; download; records `first_exported_at` but not imported until ledger upload.
4. **Ledger import** — upload BUSY account ledger; exact matches auto-reconcile; review **Exceptions** for remainder.
5. **Admin undo** — reason required; non-admin denied (if still exposed in admin tooling).
6. **Void/reversal after confirm** — correction flag / BUSY correction queue.
7. **Branch filter** — optional BUSY branch on desk export/recon.

---

## Isolated / regression evidence (unchanged)

Pre-production isolated DB results remain valid: pgTAP correction scenarios, idempotency, confirm/undo ACL, void/edit/replacement, bodyshop reverse, >5k pagination flags.

```bash
PGPORT=<free-port> npm run test:accounts-desk:sql
```

---

## Rollback

Operational: disable `busy_payment_regular_export_enabled` (already false); revert web commit if needed; keep tables for audit.

SQL: `supabase/sql_checks/rollback/accounts_busy_payment_export_rollback_DBL_0246.sql` (destructive to export history only).

---

## Validation log

| Command / check | Result |
|-----------------|--------|
| `npm run build` | PASS (simplification batch) |
| `PGPORT=* npm run test:accounts-desk:sql` | PASS (pre-rollout; unchanged DDL) |
| Production sql_checks (7) | PASS |
| Browser desk smoke | Pending post-publish |
| Browser BUSY recon | Pending post-publish |

---

## UPI pending export failure — DBL-0251 (2026-12-22)

### Symptom

Pending **UPI** export for **2026-09-02 → 2026-12-22** failed: *“3 eligible receipt(s) lack persisted voucher numbers (mechanical).”* Cash and card succeeded.

### Affected receipts (production)

| Line ID | JC number | Payment date | Amount | Reference | Posted by | Voucher (after repair) | Invoice date source |
|--------|-----------|--------------|--------|-----------|-----------|------------------------|---------------------|
| 2617 | JC-MBTPLT-JP2-2627-007683 | 2026-10-22 | ₹7,000.00 | T2610222129441263370628 | opyadav8094@gmail.com | JApp/26-27/4077 | Accounts invoice_date **2026-10-27** (Mark Done IST) |
| 3232 | JC-MBTPLT-JP2-2627-008510 | 2026-11-02 | ₹454.00 | TXSCAN2611021639569645550966 | opyadav8094@gmail.com | JApp/26-27/4078 | DMS labour **2026-11-02** / EMBTAI2627008405 |
| 5128 | JC-MBTPLT-JP2-2627-008708 | 2026-12-12 | ₹17,000.00 | 906441343723 | opyadav8094@gmail.com | JApp/26-27/4079 | Accounts invoice_date **2026-12-03** (Mark Done IST) |

### Root cause

1. **Data:** UPI lines were captured while `accounts_mechanical_effective_invoice_date` was **NULL** (no Accounts `invoice_date` and no unique live DMS labour invoice — e.g. JC 008510 only had a **Cancelled** DMS row). `accounts_capture_payment` persisted **`voucher_no` NULL**.
2. **Export:** Pending export builds rows from the full mechanical desk range; lines with null vouchers in the period triggered `isBusyPaymentExportBlocked` even when those lines were **not** in the server pending-eligible list (`tw_line_index` requires `voucher_no IS NOT NULL`).

### Corrections (production)

| Layer | Change |
|-------|--------|
| DB **DBL-0251** | Set missing `invoice_date` (and DMS invoice # where known); `accounts_mechanical_assign_eligible_null_vouchers` for the three receptions; **block** new cash/upi/card captures on/after **2026-09-02** when eligibility date unresolved |
| Web | `busyPendingPaymentExport.ts` scopes voucher fail-closed check to **pending-eligible line IDs** only |

### Cross-module scan (post-repair)

| Scope | Null cash/upi/card vouchers with eff ≥ 2026-09-02 |
|-------|---------------------------------------------------|
| Mechanical | **0** |
| Bodyshop | **1** cash line (JC JP1-2627-004741, txn 2026-07-23, eff 2026-09-25) — pre-cutoff receipt date; separate backfill if Finance wants it in BUSY pending |

### Remaining blocker

Publish **`main`** (pending-export line scoping) via `npm run publish:safe` so production Vercel matches DB repair + UX fix.

### BUSY reconciliation UX — exceptions & scroll (2026-12-22, web-only)

| Change | Detail |
|--------|--------|
| Executive workflow | Export Pending + Import BUSY Ledger only; removed bulk “not reviewed” grid from default view |
| Exceptions | Collapsed `<details>` with live count; ledger mismatches/unmatched/duplicate + voucher correction / verified-missing only |
| Admin | Collapsed admin panel: historical completion, regular-export toggle, manual bulk grid + `CONFIRM HISTORICAL` |
| Scroll fix | `.acct-page--busy-recon` overrides desk `overflow: hidden` + fixed viewport height so tables/pagination scroll |

**Build:** `tsc -b` PASS. **Browser:** local `/accounts` requires staff sign-in (BUSY tab not exercised in automation).

---

## Changed files (rollout + simplification)

- Rollout: `BusyReconciliationTab.tsx`, `BusyExportHistoryModal.tsx` (flash deps)
- Simplification: see table in **Executive UX simplification** above
- DBL-0251: `20261222120000_accounts_mechanical_null_voucher_repair_DBL_0251.sql`, sql_checks, `busyPendingPaymentExport.ts`
- This evidence doc, `ACCOUNTS-005_*_TRACKING_PLAN_2026-12-21.md`, `DB_CHANGE_LEDGER.md`