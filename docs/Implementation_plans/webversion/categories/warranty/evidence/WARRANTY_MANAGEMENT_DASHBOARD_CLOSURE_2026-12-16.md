# Warranty Management Dashboard — corrections closure (2026-12-16)

**Route:** `/reports/warranty/warranty-dashboard`

## Changes

1. **AMC** — included in `managementRollupClaims` / category summary; still excluded from legacy 10-type `rollupClaims` (Branch tab / Overview metrics unchanged).
2. **Cancellation** — only claim rows with cancel status removed; **no** DMS invoice-cancel JC blacklist; valid claims on same JC retained.
3. **Monthly matrix** — months derived from selected reporting period (or claim date span when All Dates).
4. **Status buckets** — submitted / open / settled / rejected / **partial recovery** (settled amount &lt; claimed on open claim).
5. **Tabs** — Branch performance and Recovery &amp; settlements restored alongside category-first tabs.
6. **Exports** — category summary, remarks, JC matrix, monthly (no register row cap).
7. **PART CON** — new table `warranty_part_con_data` + Import card **PART CON (Warranty billing)**; dashboard reads via `partConDashboard.ts` (same billing-type map as Hindi engine).

## Database

Apply (in order):

1. `supabase/migrations/20261216143000_warranty_part_con_data.sql` — table + warranty import RLS (matches `warranty_pdi_claim_data`; works before finance helpers exist).
2. `supabase/migrations/20261216143500_warranty_part_con_finance_rls_DBL_0206.sql` — no-op until `finance_data_read_allowed()` is present; then aligns with `warranty_wc_data` finance policies.

Pre/post checks: `supabase/sql_checks/20261216143000_warranty_part_con_DBL_0206_checks.sql`.

## Verification

```bash
npm run test:warranty-management-dashboard   # unit + live when .env.local has finance access
npm run test:warranty-dashboard              # legacy breakdown reconciliation
npm run build
```

After PART CON xlsx upload per branch slot, refresh dashboard data (cache v5).