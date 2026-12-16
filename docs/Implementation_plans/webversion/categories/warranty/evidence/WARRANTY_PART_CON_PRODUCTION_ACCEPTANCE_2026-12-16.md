# Warranty Dashboard + PART CON — production acceptance (2026-12-16)

**Status:** Conditional go — schema and code verified; **business data upload and authenticated UI sign-off pending.**

## DBL-0206 vs production (`jmdndcphkmaljhwgzqxq`)

| Authority | Repo | Production |
|-----------|------|------------|
| Migration records | `20261216143000_warranty_part_con_data.sql`, `20261216143500_warranty_part_con_finance_rls_DBL_0206.sql` | `schema_migrations`: `warranty_part_con_data_DBL_0206`, `warranty_part_con_finance_rls_DBL_0206` |
| Table + UNIQUE `(branch, portal, source_row_hash)` | Yes | Verified |
| `set_updated_at` trigger | Yes | Verified |
| RLS | Finance policies in 16143500 | `finance_read/insert/update/delete` + `admin_unrestricted_all_ops_v1` (expressions match `warranty_wc_data` byte-for-byte on 2026-12-16 query) |
| Anon access | REVOKE in migration | `has_table_privilege(anon, …, SELECT)` = false |
| Business rows | — | **0** (no PART CON Import upload yet) |

SQL checks: `supabase/sql_checks/20261216143000_warranty_part_con_DBL_0206_checks.sql` — all `ok` on prod after apply.

## ACCOUNTS-002 dependency

Production **has** `finance_data_read_allowed()` and finance-scoped RLS on `warranty_wc_data` and `warranty_part_con_data` (verified 2026-12-16). Sensitive financial warranty data **must not** be uploaded for users without finance read scope or correct `user_employee_links` / `finance_all_branches`.

Repo governance: `20261125140000_finance_data_access_hardening.sql` includes a conditional `warranty_part_con_data` block for greenfield applies after the table exists; live prod was aligned via `20261216143500` (not by re-running 20261125140000).

## Permissions (branch scope)

No parallel permission system: PART CON uses the same finance RLS as other warranty import tables. Cross-branch isolation is enforced by `finance_my_location_keys()` / `finance_all_branches_access()` in policy `USING`/`WITH CHECK` (verified identical to `warranty_wc_data`). End-user JWT proof not run in this session (requires staff login).

## Parts Consumption unchanged

`service_parts_consumption_data`: separate `parts_consumption` RBAC policies (5), unique index `uq_parts_consumption_conflict` intact; no migration touched this table.

## PART CON data reconciliation (Tata xlsx)

File: `PART CON. REPORT JUNE TO DEC.2026 (1).xlsx` (42,860 rows).

Command: `npm run test:warranty-part-con-acceptance`

| Check | Result |
|-------|--------|
| `partConDashboard.ts` vs Hindi `buildDashboardModel` (all management categories) | **0 mismatches** |
| Mapped billing totals | Warranty ₹10,293,780 (732 JCs); Updation ₹401,895 (441); Goodwill ₹579,611 (87); AMC ₹1,037,403 (206) |
| Excluded billing (Hindi parity) | Paid×33,347, INSURANCE×6,840, FOC×25 |
| Tax | Value + `Tax Amount After Discount` per line |
| Reporting period | Tata column `Date` — 42,860/42,860 in 2026-06-01…2026-12-31 after `Date` header support |
| DB dedup | SQL `ON CONFLICT (branch, portal, source_row_hash) DO UPDATE` → 1 row; test row deleted |

## Regression tests

| Test | Result |
|------|--------|
| `npm run test:warranty-management-dashboard` | Unit **OK**; live skipped (anon key, finance RLS) |
| `npm run test:warranty-part-con-acceptance` | **OK** |
| `npm run test:warranty-dashboard` | **Fail** — `permission denied` on `warranty_goodwill_data` with anon |
| `npm run build` | **OK** (prior run in integration pass; re-run after `Date` column fix) |

## Browser

`https://techwheels-service.vercel.app/reports/warranty/warranty-dashboard` → **Staff Sign In** (no session). Dashboard tabs, PART CON columns, and post-upload totals **not** verified in browser.

## Approved dashboard corrections (code)

Closure items 1–7 in `WARRANTY_MANAGEMENT_DASHBOARD_CLOSURE_2026-12-16.md` are implemented in repo; PART CON UI remains empty until Import upload.

## Remaining for full production acceptance

1. Import PART CON xlsx per branch/portal slot (4 slots).
2. Staff login → verify category PART CON ₹ / JC drills vs acceptance harness numbers for one branch.
3. Run live harnesses with a finance-scoped user session or `VITE_SUPABASE_SERVICE_KEY` in `.env.local`.
4. Deploy web build containing `Date` column period filter (`partConDashboard.ts`).
5. Optional: add `npm run test:warranty-dashboard` to CI with service role.