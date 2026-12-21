# ACCOUNTS-005: BUSY Payment Export — Voucher Tracking, Reconciliation and Pending Recovery

**Plan ID:** ACCOUNTS-005  
**Created:** 2026-12-21  
**Last Updated:** 2026-12-21  
**Priority:** HIGH  
**Owner:** Accounts + Platform Team  
**Status:** Active — **production rollout (controlled); DBL-0246 APPLIED; Finance historical UAT in progress**  
**Platform:** webversion  
**Category:** accounts  
**Route:** `/accounts` (Mechanical and Bodyshop sections)  
**Module:** `accounts`  
**Depends on:** ACCOUNTS-001 (payment lines, RApp/JApp vouchers, BUSY row builder); ACCOUNTS-002 task 4.4 (superseded in scope by this plan for **payment** export; `/busy` sales export unchanged)  
**Related:** BUSY-001 (`/busy` Party/Invoice — out of scope); ACCOUNTS-004 (Cash Book — auto receipts keep Accounts voucher numbers)  
**Ledger (proposed):** DBL-0246 — `accounts_busy_payment_export_*` schema + RPCs (PROPOSED row after plan approval)  
**Schema authority:** `supabase/backups/full_metadata.sql`; live verification 2026-12-21 on project `techwheels-services` (`jmdndcphkmaljhwgzqxq`)

---

## Executive Summary

Today, **Busy Export** on `/accounts` builds a cash/UPI/card payment workbook in the browser and downloads it. Voucher numbers are already persisted on payment lines (`RApp/26-27/*`, `JApp/26-27/*`), and export is **fail-closed** when eligible lines lack `voucher_no`. Nothing records which vouchers were exported, and download does not mean “imported into BUSY.” Executives can repeat exports or skip dates with no audit trail.

This plan adds **voucher-level tracking**, **automatic backlog recovery** (from `2026-09-02` through the selected end date), **export preview**, **persistent export batches** (atomic with generation), **manual full/partial import confirmation**, **batch history and frozen re-download**, **historical reconciliation** (without fabricating past batches), a **dashboard summary**, and **production safeguards** for voids, corrections, and mistaken confirmations.

**Risk Level:** 🔴 HIGH (live accounting; idempotency; concurrent exports; historical mass-confirm)  
**Estimated Duration:** 5–8 engineering days + UAT with Accounts  
**Rollback Strategy:** Feature flag / migration rollback drops new tables only; payment ledgers untouched. Web revert restores prior client-only download behavior.

---

## Objectives

1. Never lose track of an eligible BUSY payment voucher from **2026-09-02** onward without executive confirmation.
2. On each new export: include **all outstanding** vouchers (never exported + exported-but-unconfirmed) with export payment date ≤ selected end date, for the chosen **payment mode** and **module** (Mechanical or Bodyshop).
3. Persist every new export as an **immutable batch**; re-download reproduces the same workbook; confirmation is separate from download.
4. Provide **historical reconciliation** and **operational dashboard** without auto-marking pre-tracking vouchers as imported.
5. Resolve the **Mechanical sibling payment line date-filter** gap inside this export workflow only.

---

## Stage 1 — Audit findings (verified 2026-12-21)

### Code (confirmed)

| Finding | Evidence |
|--------|----------|
| Busy Export lives on `AccountsPage.tsx` | `exportBusyPayments()` ~L880: loads export RPC data, builds rows via `buildMechanicalBusyPaymentExportRows` / `buildBodyshopBusyPaymentExportRows`, writes XLSX client-side, **no server write** |
| Shared row builder | `src/lib/api/accounts.ts`: `BUSY_PAYMENT_EXPORT_HEADERS`, `BUSY_PAYMENT_ACCOUNT_DR`, `buildBusyPaymentExportRows` |
| Voucher numbers not generated at export | Comment ~L1573; rows use `line.voucher_no` only |
| Cutoff | `ACCOUNTS_VOUCHER_CUTOFF_DATE = '2026-09-02'`; `isMechanicalRappJappEligible` |
| Block without voucher | `isBusyPaymentExportBlocked` / `missingEligibleVoucherCount` |
| Cash → RApp; UPI/Card → JApp | `accounts_mechanical_next_voucher_no` in DB (ACCOUNTS-001) |
| Mechanical vs Bodyshop date filter | Mechanical: `restrictLinesToRange: false` (~L1718) — sibling lines outside UI period can export; Bodyshop: `restrictLinesToRange: true` on `txn_date` |
| Export data source | `exportMechanicalCases` / `exportBodyshopCases` → RPCs `export_accounts_mechanical_cases`, `export_accounts_bodyshop_cases` (`accountsDesk.ts`) |
| Bodyshop receipt predicate | `isBodyshopAccountsCustomerReceiptLine`: customer receipt, not reversed |
| Effective BUSY payment date | `mechanicalBusyPaymentExportDateYmd`: `payment_received_date` → invoice_date → unique DMS labour date |

### Database (confirmed)

| Finding | Evidence |
|--------|----------|
| **No** payment export tracking tables | Live DB: no `busy_export*` / `accounts_busy*` export tables (only `busy_parts`, `busy_insurance_master`, etc.) |
| Voucher uniqueness | Per-table partial unique indexes on `voucher_no` (baseline migration); live: **0** internal duplicates (mech/bs), **0** cross-module collisions on same `voucher_no` |
| Payment identity | Mechanical: `accounts_mechanical_payment_lines.id` (void via `voided_at`); Bodyshop: `bodyshop_settlement_lines.id` (`is_reversed`) |
| Export excludes voided mech lines | `export_accounts_mechanical_cases` filters `voided_at IS NULL` |
| Permissions | `accounts_can_access()` view; `accounts_can_modify()` for writes; `accounts_my_permissions()` RPC |
| Audit pattern | `accounts_audit_log` insert-only; `accounts_audit()` internal |

### Product / governance (confirmed)

| Finding | Evidence |
|--------|----------|
| ACCOUNTS-001: org-wide Accounts list | No branch filter on mechanical/bodyshop list RPCs today |
| ACCOUNTS-002 CAP-019 / task 4.4 | Proposed simpler `busy_export_runs` (period hash only) — **insufficient** for this spec; superseded for payment export by ACCOUNTS-005 |
| BUSY-001 backlog | Optional export-run log for `/busy` sales workbooks — **separate** from payment vouchers |

### Fit-gap (summary)

| Requirement | Current | Gap |
|-------------|---------|-----|
| Voucher states pending / exported / imported | None | **New** state model + DB |
| Backlog auto-include to end date | Period tied to desk filters; mech includes out-of-period lines on same case | **New** export-specific query + fix mech line date rule |
| Preview + warn on re-export | None | **New** UI + preview RPC |
| Export batches + atomic record | Client download only | **New** batch tables + create RPC |
| Import confirmation | None | **New** confirm RPCs + audit |
| History + re-download | None | **New** UI + stored row snapshots |
| Historical reconciliation | None | **New** UI + confirm path (no fake batches) |
| Dashboard | None | **New** summary RPC |
| Branch filter | Column exists on cases; no RPC filter | **Optional filter in v1** — see decisions |
| Payment mode | UI allows `all` | Spec implies **single mode** per export — tighten UX |

---

## Stage 2 — Proposed design

### A. Voucher identity and state

**Canonical key:** `(source_module, source_line_id)` where:

- `source_module = 'mechanical'` → `accounts_mechanical_payment_lines.id`
- `source_module = 'bodyshop'` → `bodyshop_settlement_lines.id` (customer cash/upi/card receipts only)

**Display key:** persisted `voucher_no` (globally unique per table today; cross-module collision **0** in prod but composite key still required).

**Table: `accounts_busy_payment_voucher_state`** (one row per canonical key, created lazily on first export or reconciliation touch):

| Column | Purpose |
|--------|---------|
| `source_module`, `source_line_id` | PK |
| `voucher_no` | Denormalized; immutable unless line void rules apply |
| `import_confirmed_at`, `import_confirmed_by`, `import_confirmation_kind` | `batch` \| `historical` \| `admin_correction` |
| `first_exported_at` | First batch membership |
| `source_voided_at` | Snapshot when line voided/reversed after confirmation |
| `needs_busy_attention` | Set when void/reversal/amount change after `import_confirmed_at` |

**Logical states (derived):**

1. **Pending (never exported):** eligible line, no row in any batch, `import_confirmed_at` IS NULL  
2. **Exported (unconfirmed):** in ≥1 batch, `import_confirmed_at` IS NULL  
3. **Imported:** `import_confirmed_at` IS NOT NULL  

Download **never** sets imported.

### B. Export batches

**Table: `accounts_busy_payment_export_batches`**

- `id` (bigserial), `batch_code` (human id, e.g. `BPE-20261221-0001`)
- `created_at`, `created_by`, `created_by_name`
- `module` mechanical \| bodyshop
- `payment_mode` cash \| upi \| card
- `period_from`, `period_to` (selected UI period; backlog uses cutoff `2026-09-02` as implicit from)
- `branch_filter` nullable (see decisions)
- `status` pending_confirmation \| partial \| confirmed \| void (batch void admin-only)
- Counts: `voucher_count`, `total_amount`
- `workbook_sha256` (hash of canonical row JSON array)
- `generation_status` prepared \| failed (no download if not `prepared`)

**Table: `accounts_busy_payment_export_batch_lines`**

- `batch_id`, `source_module`, `source_line_id`
- `sort_order`
- **`row_snapshot` jsonb** — exact BUSY columns at generation time (re-download source of truth)
- `confirmed_at`, `confirmed_by` nullable (per-line partial confirm)
- UNIQUE (`batch_id`, `source_module`, `source_line_id`)

**Immutable batch rule:** Re-download reads `row_snapshot` only — no recomputation from live payment data.

### C. Eligibility and backlog (server-side)

New STABLE/transaction RPCs (names indicative):

1. **`accounts_busy_payment_export_preview(p_module, p_mode, p_from, p_to, p_branch)`**  
   Returns buckets: `backlog_count/amount`, `period_count/amount`, `previously_exported_unconfirmed_count`, `rows[]` for inspection, blocking `missing_voucher_count`.

2. **`accounts_busy_payment_export_create(p_module, p_mode, p_from, p_to, p_branch, p_idempotency_key)`**  
   In one transaction: validate preview again → insert batch + lines + upsert `voucher_state.first_exported_at` → return `batch_id`, `batch_code`, `rows` for XLSX.  
   **Idempotency:** unique on (`created_by`, `idempotency_key`) returns existing batch if repeat click.  
   **Concurrency:** `pg_advisory_xact_lock` hashed by module+mode or row-level locks on voucher keys when attaching to batch.

**Eligibility rules (align with existing builder):**

- Modes: cash, upi, card only (`busyPaymentAccountDr` mapping unchanged).
- Mechanical: not voided; Bodyshop: `isBodyshopAccountsCustomerReceiptLine` equivalent in SQL.
- `voucher_no` present; eligible invoice/date ≥ `2026-09-02` (same rules as `mechanicalVoucherEligibilityYmd` / bodyshop parallels).
- **Export date** `mechanicalBusyPaymentExportDateYmd` ≤ `p_to` and ≥ cutoff.
- **Mechanical fix:** apply export-date window to **each line** (same as Bodyshop `restrictLinesToRange`), not sibling lines outside range.
- Exclude `import_confirmed_at IS NOT NULL`.
- Include lines in any prior unconfirmed batch (with UI warning).

**Case fetch:** Do not reuse desk `export_accounts_*` period on Mark Done for BUSY; dedicated SQL joining lines → cases for display fields only.

### D. Import confirmation

**RPC: `accounts_busy_payment_confirm_import`**

- Params: `batch_id`, optional `source_line_ids[]` (empty = full batch), `confirm_all boolean`
- Checks `accounts_require_modify()`
- Idempotent: already-confirmed lines no-op
- Sets `import_confirmed_*` on `voucher_state` and matching `batch_lines.confirmed_at`
- Writes `accounts_audit_log` with action `busy_payment_import_confirm` or `busy_payment_historical_import`
- **Cross-batch consistency:** confirming a voucher updates global `voucher_state` and marks that voucher confirmed in **all** open batch lines sharing the same canonical key

**RPC: `accounts_busy_payment_undo_import_confirmation`** (admin only)

- Requires `accounts_can_modify()` + `is_admin()` or dedicated `accounts` admin flag
- Mandatory reason; audit row `busy_payment_import_undo`

### E. Historical reconciliation

- Screen: **Historical BUSY reconciliation** (Accounts sub-tab or modal from Busy Export toolbar).
- Lists eligible **never-confirmed** vouchers from `2026-09-02` with filters: date range, mode, module, branch, voucher search.
- Confirm individual or bulk selection → `import_confirmation_kind = 'historical'` **without** creating export batch.
- **Activation guard:** `accounts_settings.busy_payment_historical_reconciliation_enabled` (default `false`); only `accounts` admin can enable after Finance sign-off. Bulk confirm > N vouchers requires typing confirm phrase (configurable N, default 50).

### F. Dashboard summary

**RPC: `accounts_busy_payment_export_dashboard(p_module, p_branch)`**

- Unique voucher counts/amounts: never exported, exported-unconfirmed, imported
- Oldest outstanding payment date
- Historical reconciliation progress (% confirmed by month/mode)

### G. UI (web)

| Area | Change |
|------|--------|
| Busy Export button | Opens **preview modal** (Portal pattern like `CreditRequestModal`) |
| Preview | Summary tiles + voucher table + warnings for re-exported rows |
| Confirm download | Calls `export_create` RPC; on success triggers XLSX from returned rows; on failure **no** download |
| Toolbar | **BUSY Export History** button → list batches, filters, detail drawer, re-download, confirm |
| Dashboard | Compact strip above tabs or inside preview (counts from dashboard RPC) |
| Payment mode | **Require** cash \| upi \| card (disable Busy Export when mode is `all`) |

Reuse: `BUSY_PAYMENT_EXPORT_HEADERS`, existing Account CR resolution for **new** exports only; re-download uses snapshots.

### H. Payment correction / void (unresolved rules — need approval)

| Event | Proposed behavior |
|-------|-------------------|
| Void/delete after never exported | Exclude from eligibility (already voided) |
| Void after exported, not confirmed | Remove from future exports; flag batch lines `source_voided` |
| Void after **confirmed** imported | Set `needs_busy_attention`; **do not** auto re-export; show in “BUSY correction” queue (read-only list in v1) |
| Admin edit amount/mode on mech line | Same as void case if material change |
| Bodyshop reversal line | Mirror void rules |

**Business sign-off required** before implementation for correction workflow in BUSY (manual journal vs re-export).

---

## Phase breakdown

### Phase 0 — Governance
- ⏳ Finance + Engineering approve this plan and open questions below  
- ⏳ Add DBL-0246 PROPOSED row to `DB_CHANGE_LEDGER.md`  
- ⏳ Cross-link ACCOUNTS-001, supersede ACCOUNTS-002 task 4.4 note for payment export  

### Phase 1 — Database (DBL-0246)
- ⏳ Migration: tables, indexes, RLS, grants  
- ⏳ RPCs: preview, create, list batches, get batch, confirm, undo, dashboard, historical list/confirm  
- ⏳ `supabase/sql_checks` paired file + rollback SQL  
- ⏳ Extend `supabase/tests/accounts_desk/` for batch + confirmation flows  

### Phase 2 — API + export logic
- ⏳ `src/lib/api/accountsBusyPaymentExport.ts` (thin RPC wrappers)  
- ⏳ Mechanical export-date filter fix in **server eligibility** (not desk list)  
- ⏳ Keep client builder for **new** exports; snapshot stored server-side  

### Phase 3 — UI
- ⏳ Preview modal, history page/panel, reconciliation UI, dashboard strip  
- ⏳ Wire Busy Export + disable when mode `all`  

### Phase 4 — Validation
- ✅ Isolated DB: DBL-0246 apply + `sql_checks` in `run_local.sh`; pgTAP `50_busy_payment_export` (25 tests: confirm, undo, corrections, idempotency, >5k pagination)  
- ✅ `npm run build` PASS  
- ⏳ Full 25-scenario matrix — automated partial; browser scenarios pending Finance  
- 🔄 Signed-in browser UAT — desk PASS; BUSY recon load fix deployed pending push  
- ✅ Production `sql_checks` — 7/7 PASS (2026-12-21)  

### Phase 5 — Rollout
- ✅ Apply DBL-0246 (Supabase MCP, 2026-12-21)  
- ✅ Historical reconciliation **UI live** from 2026-09-02; workflow “complete” **not** marked; regular export **off**  
- ✅ Web on `main` / Vercel (`cf0cb952`); ⏳ push bugfix for reconciliation load loop  

---

## Activity tracker

### Legend
- ✅ COMPLETED · 🔄 IN PROGRESS · ⏳ PENDING · ❌ BLOCKED

### Phase 0
```
✅ 0.1 | Stage 1 audit (code + live DB) | Agent | 2026-12-21 | 2026-12-21 | This plan
✅ 0.2 | Stakeholder approval | User | 2026-12-21 | 2026-12-21 | OD-01–OD-06 locked
✅ 0.3 | DBL-0246 ledger APPROVED | Agent | 2026-12-21 | 2026-12-21 | Not applied prod
```

### Phase 1–5
```
✅ 1.1 | DBL-0246 migration + checks | Agent | 2026-12-21 | 2026-12-21 | Awaiting DB apply
✅ 2.1 | API layer | Agent | 2026-12-21 | 2026-12-21 | accountsBusyPaymentExport.ts
✅ 3.1 | Accounts UI | Agent | 2026-12-21 | 2026-12-21 | Preview/history/recon tab
🔄 4.1 | Automated + practical verification | Agent | 2026-12-21 | 2026-12-21 | SQL + prod checks PASS; Finance UAT remaining
✅ 5.1 | Production apply | Agent | 2026-12-21 | 2026-12-21 | MCP apply; sql_checks 7/7
🔄 5.2 | Web publish + recon UI fix | Agent | 2026-12-21 | - | cf0cb952 live; flash-deps fix pending push
```

---

## Approved decisions (2026-12-21)

| ID | Decision |
|----|----------|
| OD-01 | Preserve org-wide Accounts permissions; optional **BUSY branch** filter on desk (no new branch RBAC). |
| OD-02 | BUSY payment export requires **Cash, UPI or Card** (not All). |
| OD-03 | Post-import void/reversal → **`needs_busy_correction`** / “BUSY correction pending”; no re-export or new voucher. |
| OD-04 | **`is_admin()`** only for undo import confirmation; mandatory reason + audit (verified in migration). |
| OD-05 | Bulk historical ≥50 → type **`CONFIRM HISTORICAL`** with count/amount shown in UI. |
| OD-06 | ACCOUNTS-002 task **4.4 superseded** for payment export; `/busy` sales export unchanged. |

### Additional approved requirements

- Historical reconciliation from **2026-09-02**; default **unreviewed** (nothing assumed imported).
- **Regular pending-export workflow** gated: `historical_reconciliation_completed_at` + `busy_payment_regular_export_enabled` (both admin).
- Until regular workflow is active: **desk-period export** with batch tracking preserved (existing desk filters).
- Reconciliation statuses: **unreviewed**, **verified_imported**, **verified_missing**.
- Frozen batch re-download; workbook headers unchanged.

---

## Risk assessment

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Double import to BUSY | Medium | High | Warnings on re-export; confirmation idempotency; history |
| Concurrent duplicate batches | Medium | Medium | Idempotency key + transactional locks |
| Mechanical date rule change surprises | Medium | Medium | Scope to BUSY export RPC only; regression tests |
| Historical mass confirm | Low | High | Feature flag + bulk phrase |
| Snapshot drift from live data | Low | Low | Re-download from snapshot only; label clearly |
| High-risk publish gate | Certain | — | `publish:ready` accounting paths; independent review |

---

## Success criteria

- ✅ Acceptance scenario (21 Dec / UPI / 60 vouchers) passes on synthetic + staging data  
- ✅ Download never sets imported; partial confirm leaves remainder exportable  
- ✅ Re-download byte-identical workbook to original batch  
- ✅ Dashboard counts use unique `(source_module, source_line_id)`, not batch line counts  
- ✅ Unauthorized users cannot confirm or undo  
- ✅ Failed batch create never shows success download  

---

## Validation checklist (from product spec)

1. First-time export · 2. Skipped dates · 3. Late historical payment · 4–6. Mode-specific · 7. JApp sequence · 8. Repeat without confirm · 9–10. Full/partial confirm · 11. Re-download · 12–13. Historical confirm · 14. Duplicate confirm · 15. Concurrent exports · 16. Branch filter (if OD-01 approved) · 17. Authz · 18. Missing voucher · 19. Failed batch record · 20. Void after confirm · 21–22. Mech/BODY + end date · 23. XLSX headers unchanged · 24. Dashboard dedupe · 25. Cutoff 2026-09-02  

Evidence file (after implementation): `docs/Implementation_plans/webversion/categories/accounts/evidence/ACCOUNTS-005_BUSY_PAYMENT_EXPORT_VERIFICATION_2026-12-21.md`

---

## Communication & sign-off

**Implementation approval (required before Phase 1):**

- [ ] Finance head: _______________ Date: ______  
- [ ] Engineering owner: _______________ Date: ______  

---

## Notes

### 2026-12-21 — Plan authored
- Live DB: 4177 mechanical + 463 bodyshop customer receipts with vouchers; no export tracking infra.  
- Aligns with user request Stages 1–2; Stage 3 blocked until sign-off above.