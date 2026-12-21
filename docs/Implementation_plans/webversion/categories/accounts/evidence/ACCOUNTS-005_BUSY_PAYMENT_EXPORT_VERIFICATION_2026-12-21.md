# ACCOUNTS-005 — BUSY payment export verification evidence

**Date:** 2026-12-21 (pre-production verification phase)  
**Plan:** ACCOUNTS-005  
**Migration:** DBL-0246 (`20261231120000_accounts_busy_payment_export_DBL_0246.sql`)  
**Production apply / deploy:** **Not authorized** in this phase

---

## Executive readiness

| Gate | Result |
|------|--------|
| Isolated DB: migration apply | **PASS** — via `npm run test:accounts-desk:sql` (applies DBL-0246 on throwaway Postgres + `full_metadata.sql` seed) |
| Isolated DB: `sql_checks` | **PASS** — same harness runs `supabase/sql_checks/20261231120000_accounts_busy_payment_export_DBL_0246_checks.sql` (all boolean checks `t`) |
| Isolated DB: pgTAP regression | **PASS** — `50_busy_payment_export.test.sql` (25 assertions) + existing accounts_desk suite |
| `npm run build` | **PASS** — 2026-12-21 |
| Signed-in browser UAT | **NOT RUN** — blocker below |
| Production DBL-0246 apply | **NOT DONE** — by authorization |

### **Production readiness: NO-GO**

Ship DBL-0246 to production and enable the web UI there only after: (1) authorized production migration apply + post-apply `sql_checks`, (2) Finance signed-in UAT on an environment whose database has DBL-0246 applied (staging or prod post-migrate), (3) explicit go-live approval.

---

## UAT blocker (browser)

| Blocker | Detail |
|---------|--------|
| No staging Supabase + web target in workspace | No `.env.local` / staging URL with ACCOUNTS-005 build pointed at a migrated database |
| Production web login | `https://techwheels-service.vercel.app/accounts` requires staff credentials (not available to automation); production Postgres **does not** include DBL-0246 (`schema_migrations` has no `20261231120000`) |
| Deploy restraint | Web changes are **not** on production until `main` push/Vercel build — intentionally not done this phase |

**Manual UAT script** (for Finance on staging or post-migrate prod): see checklist §Browser below.

---

## 1. Confirmed payment correction scenarios (isolated SQL evidence)

| Scenario | Mechanism | Test / evidence | Result |
|----------|-----------|-----------------|--------|
| Mechanical void after import | `trg_accounts_busy_payment_mech_void` | `50_busy_payment_export` — void RPC after confirm | **PASS** — `needs_busy_correction = true` |
| Mechanical admin edit (void + replacement) | `update_accounts_mechanical_payment` → void + `accounts_capture_payment` | Same file — admin edit cash→UPI same amount | **PASS** — original line flagged; **replacement line passes `validate_line`** |
| Replacement in new export before correction cleared | OD-03: no auto re-export of corrected voucher | `validate_line` on new line while old has `needs_busy_correction` | **PASS** — replacement **may** enter export; original stays correction-pending |
| Bodyshop reversal | `trg_accounts_busy_payment_bs_reversed` + `reverse_bodyshop_settlement_line` | Same file — imported state then RPC reverse | **PASS** when seed has eligible cash receipt with voucher |
| Bodyshop deletion | `prevent_bodyshop_settlement_line_mutation` blocks DELETE | No trigger on DELETE (lines are append-only) | **N/A by design** — corrections via reversal RPC only; **not a gap** for live data model |
| Direct amount/mode edit without void on imported line | Admin path always voids first | Code review `update_accounts_mechanical_payment` | **Consistent** — non-admin cannot edit posted lines |
| In-place edit preserving same line id | N/A for admin edit | New capture line **new** `source_line_id` / new voucher | **Documented** — BUSY correction applies to **original** voucher id; replacement is a **new** BUSY voucher if exported |

### Unresolved accounting decisions (none blocking code)

- **Replacement before correction cleared:** Approved behavior — replacement is a new payment line and may be exported; executives must still clear BUSY for the **original** voucher (OD-03). No rule change proposed.
- **Bodyshop delete:** Product does not allow delete; no BUSY delete trigger required.

---

## 2. Acceptance scenarios (ACCOUNTS-005 matrix)

Plan reference: scenarios 1–25 in ACCOUNTS-005 plan §Acceptance.

| # | Scenario | Automated (isolated DB) | Browser UAT |
|---|----------|-------------------------|-------------|
| 1–2 | First export / skipped dates | Partial — export create + date validation in RPC | Pending |
| 3 | Late historical payment | Recon list + summary pagination | Pending |
| 4–6 | Mode-specific export | Mechanical cash/upi in tests | Pending |
| 7 | JApp sequence | Seed + voucher assignment (ACCOUNTS-001) | Pending |
| 8 | Repeat without confirm | `exported_unconfirmed` / validate blocks confirmed | Partial PASS |
| 9–10 | Full / partial confirm | **PASS** — pgTAP | Pending |
| 11 | Re-download | Batch `row_snapshot` frozen (RPC); UI wired | Pending |
| 12–13 | Historical confirm | `reconciliation_apply` + bulk phrase in UI | Pending SQL phrase |
| 14 | Duplicate confirm | Confirm only `confirmed_at IS NULL` lines | **PASS** |
| 15 | Concurrent exports | **PASS** — idempotency key → one batch | Pending |
| 16 | Branch filter | RPC supports `p_branch` | Pending |
| 17 | Authz | **PASS** — undo non-admin; view RPC | Pending |
| 18 | Missing voucher | Export builder fail-closed (ACCOUNTS-001) | Pending |
| 19 | Failed batch record | `generation_status` prepared/failed | Not exercised |
| 20 | Void after confirm | **PASS** | Pending |
| 21–22 | Mech/BS + end date | Server `mech_line_export_date` + DMS fallback | Partial PASS |
| 23 | XLSX headers | Constant `BUSY_PAYMENT_EXPORT_HEADERS` | Pending |
| 24 | Dashboard dedupe | `accounts_busy_payment_dashboard` | Pending |
| 25 | Cutoff 2026-09-02 | **PASS** — sql_checks + RPC | Pending |

---

## 3. Browser UAT checklist (manual — not executed here)

1. Sign in as Accounts modify; open `/accounts` → BUSY reconciliation / export.
2. Select **UPI** only — confirm **All** disabled for Busy Export.
3. Preview: backlog + period buckets when regular export active; desk scope when not.
4. Download: batch created; Excel headers match `BUSY_PAYMENT_EXPORT_HEADERS`; voucher column populated.
5. History: partial confirm (count/amount), full confirm, frozen re-download.
6. Admin: undo with mandatory reason; non-admin denied.
7. Reconciliation: paginate >500 rows; summary totals; bulk ≥50 with `CONFIRM HISTORICAL`.
8. Admin: complete historical; enable regular only when unreviewed eligible = 0.
9. Optional branch filter on preview/recon.
10. Double-click export — single batch (idempotency).

---

## 4. Concurrent export / idempotency (SQL)

- **PASS** — Two `accounts_busy_payment_export_create` calls with the same `idempotency_key` return the same `batch.id`; one row in `accounts_busy_payment_export_batches`.
- Advisory lock `abp_export_{module}_{mode}` on create (migration).

---

## 5. Isolated non-production apply + sql_checks

**Commands (local only):**

```bash
PGPORT=<free-port> npm run test:accounts-desk:sql
# Applies: full_metadata + seed + DBL-0246 + sql_checks + pgTAP (10/30/40/50)
```

**sql_checks observed (all true):** `settings_regular_export_col`, `voucher_state_table`, `export_create_fn`, `cutoff_date_ok`, `voucher_flags_fn`, `mech_line_export_date_fn`, `mech_delete_trigger`.

**Optional:** `bash supabase/tests/accounts_desk/apply_dbl_0246_checks_local.sh` after a running `accounts_desk_test` instance.

---

## 6. Rollback safety (DBL-0246)

**Script:** `supabase/sql_checks/rollback/accounts_busy_payment_export_rollback_DBL_0246.sql`

| Aspect | Assessment |
|--------|------------|
| Payment ledgers | **Safe** — rollback does not touch `accounts_mechanical_payment_lines` / `bodyshop_settlement_lines` |
| After production use | **Destructive** — `DROP TABLE` removes all batch snapshots, confirm timestamps, reconciliation status, audit-linked workflow settings |
| Recovery | No auto-recovery of export history; restore from backup or re-run historical reconciliation |
| Known defect | `DROP FUNCTION accounts_busy_payment_validate_line(...)` arity may not match deployed signature — run rollback only with review/fix forward; prefer **disable regular export** + web revert before drop in incident |

**Operational rollback (preferred):** Turn off `busy_payment_regular_export_enabled`; revert web to prior commit; keep tables for audit until retention policy allows governed drop.

---

## 7. Validation log (2026-12-21)

| Command | Result |
|---------|--------|
| `npm run build` | PASS |
| `PGPORT=54360 npm run test:accounts-desk:sql` | PASS (includes sql_checks + 50_busy 25 tests) |
| Production migration | Not run |
| Browser UAT | Not run (credentials / unmigrated prod DB) |

---

## Changed files (verification phase)

- `supabase/tests/accounts_desk/50_busy_payment_export.test.sql` — correction, bodyshop reverse, idempotency, pagination
- `supabase/tests/accounts_desk/run_local.sh` — sql_checks after migration apply
- `supabase/tests/accounts_desk/apply_dbl_0246_checks_local.sh` — optional checks-only helper
- This evidence doc + plan tracker update

---

## Proposed production rollout sequence (when authorized)

1. **Freeze** — `npm run build` + `npm run test:accounts-desk:sql` on release SHA.
2. **Migrate** — Apply `20261231120000_accounts_busy_payment_export_DBL_0246.sql` on production via governed path (`apply-sql-files.mjs` or approved MCP); run `sql_checks` on production.
3. **Verify DB** — `accounts_busy_payment_workflow_status()`; historical reconciliation **off**; regular export **off**.
4. **Deploy web** — `git push origin main` (Vercel production) after ACCOUNTS-005 UI on `main`.
5. **Finance UAT** — Historical reconciliation on prod data; then admin enable regular export.
6. **Monitor** — Export batches, correction queue, audit log for confirm/undo.

---

## Remaining blockers for GO

1. Authorized **production** DBL-0246 apply + production `sql_checks`.  
2. **Signed-in browser UAT** on migrated environment.  
3. **`main` publish** of web UI (not done this phase).  
4. Finance sign-off on replacement-voucher policy (documented above; default accepted).