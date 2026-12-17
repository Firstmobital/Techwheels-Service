# Module-Route Canonical Contract

**Document ID:** MODULE-ROUTE-001  
**Version:** 1.0  
**Last Updated:** 2026-12-12 (DRIVER-001: driver_management, driver_tasks, Reports > Drivers)  
**Owner:** Techwheels Dev Team + GitHub Copilot  

---

## Overview

This document defines the authoritative mapping between database modules and frontend routes. It serves as the single source of truth for RBAC permission-to-route resolution and frontend navigation logic.

### Principles
1. **Deny by default**: Routes not in this contract are not accessible.
2. **Explicit mapping**: Each module-route pair is intentional and documented.
3. **Module name integrity**: Module names from the `public.modules` table are the authority.
4. **Frontend route management**: Routes are managed in `src/App.tsx` using `ROUTE_MODULE_MAP`.

---

## Module-Route Matrix

| Module ID | Module Name | DB Route | Frontend Route(s) | Page Component | Status | Notes |
|-----------|-------------|----------|-------------------|-----------------|--------|-------|
| 1 | `job_cards` | `/job-cards` | `/import`, `/autodoc` | ImportPage, JobCardPage | Active | Import/AutoDoc both access job card data |
| 2 | `invoices` | `/invoices` | *(No frontend page)* | N/A | Defined | DB-only table; accessed via reports aggregation |
| 3 | `parts_inventory` | `/parts/inventory` | *(No frontend page)* | N/A | Defined | DB-only table; accessed via reports aggregation |
| 4 | `parts_orders` | `/parts/orders` | *(No frontend page)* | N/A | Defined | DB-only table; accessed via reports aggregation |
| 5 | `parts_consumption` | `/parts/consumption` | *(No frontend page)* | N/A | Defined | DB-only table; accessed via reports aggregation |
| 6 | `employees` | `/employees` | `/settings` | SettingsPage | Active | Employee master data management |
| 7 | `reports` | `/reports` | `/reports` | ReportsPage + sub-routes | Active | Analytics and cross-module dashboards. `driver_management` users may also open `/reports` but see only the Drivers category (`visibleReportCategories`); every other category needs `reports` (P&L also needs `pnl_report`). |
| 8 | `admin` | `/admin` | `/admin` | AdminPage | Active | User and permission management |
| 10 | `reception` | `/reception` | `/reception` | ReceptionPage | Active | Front desk vehicle intake and SA assignment |
| 11 | `payroll` | `/payroll` | `/payroll` | PayrollPage | Active | Payroll management: attendance, advances, processing, salary slips |
| — | `help_tickets` | — | — | — | Removed | Help Tickets module removed (web, mobile and database). Ticket data backed up before the database cleanup. |
| — | `chat` | `/chat` | `/chat` | ChatPage | Active | Dealer-scoped customer vehicle inbox. Header icon sits left of the notification bell. View permission can list and send. |
| — | `bodyshop_recovery` | `/bodyshop-recovery` | `/bodyshop-recovery` | BodyshopRecoveryPage | Active | DO / insurance-due book. Org-wide. More + Post Payment (Stage 18 DO) on-page. |
| — | `busy` | `/busy` | `/busy` | BusyAccountingPage | Active | BUSY Party Account + Invoice Voucher export from `psf_revenue_dms` + persisted `busy_parts`. Mapped Parts-only dealer invoices use `busy_parts_account_master` when no Labour row exists. |
| — | `accounts` | `/accounts` | `/accounts` | AccountsPage | Active | Mechanical Mark Done invoice capture from 11-Sep-2026 + Bodyshop Stage 18 settlement receipts (DO/insurance and customer-diff on `bodyshop_settlement_lines`). Not BUSY. Recovery remains the insurance-due follow-up book. |
| — | `accounts_keep_on_credit` | *(none)* | *(No frontend page)* | N/A | Active | Capability-only Admin → Permissions grant for Mechanical Keep on Credit. Not a nav/route module. Platform `is_admin()` and linked active GM also qualify. Not `accounts.can_modify`. Desk access still requires module `accounts`. |
| — | `driver_management` | `/driver-management` | `/driver-management` | DriverManagementPage | Active | DRIVER-001 coordinator desk on `driver_trips` (one row per pickup/drop leg): assign by employee code, trip drawer (photos, signature, timeline, override with reason), driver board, customer WhatsApp panel, print sheet. Route guard `['driver_management','admin']`. Also opens Reports > Drivers. Data access is RLS + `driver_*` RPCs (coordinator = admin or `driver_management` view, dealer-scoped). |
| — | `driver_tasks` | *(mobile only)* | `/(tabs)/driver-tasks`, `/driver-trips/[id]` (mobile) | DriverTasksScreen, trip screen | Active | DRIVER-001 driver app: own trips by employee code (`user_employee_links`), duty on/off with KM, step-by-step trip with photos + signature, offline outbox, This month summary. Home tile shown for `driver_tasks`, `driver_management` or role `driver`. A driver always sees trips assigned to their own employee code. |
| — | `insurance_renewal_accounts` | `/insurance-renewal-accounts` | `/insurance-renewal-accounts/*` | InsuranceRenewalAccountsPage | Active (DB pending DBL-0238) | IRA-001. View = open module and own cases; modify = create entries / bulk import / request discounts and refunds. Sub-tabs: dashboard, new, renewals, bank, reconcile, unidentified, refunds, reports. Accounts tabs need `ira_accounts`. |
| — | `ira_accounts` | *(none)* | *(capability)* | N/A | Active (DB pending DBL-0238) | Capability: bank statements, Payment Inbox sync, confirm matches, direct/cash receipts, record refund payments, classify credits. Not a nav module. |
| — | `ira_accounts_manager` | *(none)* | *(capability)* | N/A | Active (DB pending DBL-0238) | Capability: everything in `ira_accounts` + reverse matches and refund payments, reopen cases, manage bank accounts, approve discounts. |
| — | `ira_insurance_manager` | *(none)* | *(capability)* | N/A | Active (DB pending DBL-0238) | Capability: approve refunds and discounts, change case owner, cancel cases. |

**Legend:**
- **Module Name**: Authoritative name from `public.modules.name`
- **DB Route**: Route defined in `public.modules.route`
- **Frontend Route(s)**: Actual routes served in React app
- **Page Component**: React component(s) rendering that route
- **Status**: Whether the module is currently in use and accessible

---

## Frontend Route-to-Module Resolution

### Primary Routes (with module guards)

```typescript
// From src/App.tsx :: ROUTE_MODULE_MAP
const ROUTE_MODULE_MAP: Record<AppRoute, ModuleName[]> = {
  '/import':   ['job_cards'],              // Import/Job Card creation
  '/reception':['reception'],              // Front desk intake records
  '/reports':  ['reports', 'driver_management'], // Reports & Analytics (driver_management: Drivers category only)
  '/settings': ['employees'],              // Employee master data
  '/admin':    ['admin'],                  // Admin panel
  '/autodoc':  ['autodoc'],
  '/parts-spm': ['parts_spm'],
  '/busy': ['busy'],
  '/accounts': ['accounts'],
  '/chat': ['chat'],
  '/driver-management': ['driver_management', 'admin'],
  // ...other routes: see src/App.tsx
}
```

### Secondary Routes (no module guard)

- `/` (root) → Always accessible
- `/home` → Always accessible when authenticated
- `/reset-password` → Always accessible (auth flow)
- `/auth/callback` → Always accessible (auth flow)
- `*` (catch-all) → Denied by default if not in ROUTE_MODULE_MAP

---

## Permission Resolution Flow

When a user navigates to a route:

1. **Load permissions**: Call `supabase.rpc('get_all_my_permissions')` → returns `module_name` for each allowed module
2. **Check route access**: Verify `location.pathname` against `ROUTE_MODULE_MAP`
3. **Intersect modules**: If user has any module in `ROUTE_MODULE_MAP[route]`, allow access
4. **Default admin access**: If user role is `admin`, grant access to all active modules
5. **Render or deny**: If allowed, render page; else show `AccessDenied` component

---

## Adding a New Module

### Step 1: Database

1. Add row to `public.modules` with unique `name` and `route`
2. Create corresponding row in `public.user_module_permissions` for each user who needs access
3. Run migration and backup via `supabase db pull`

### Step 2: Frontend

1. Add **TypeScript type** to `ModuleName` union in `src/App.tsx`
2. Add **entry** to `ROUTE_MODULE_MAP` for each frontend route that should allow this module
3. Create or reuse **page component** for the new route
4. Add **nav item** to `NAV_ITEMS` if it should appear in sidebar/mobile nav (optional)
5. Build and test RBAC guards: `npm run build`

### Step 3: Documentation

1. Update this document's **Module-Route Matrix** table
2. Update [CURRENT_STATE.md](./CURRENT_STATE.md) if onboarding or role defaults changed
3. Notify QA for testing the new module access matrix

---

## Module-Route Audit Checklist

Run this checklist monthly to prevent drift:

- [ ] DB modules in `public.modules` match TypeScript `ModuleName` type
- [ ] All entries in `ROUTE_MODULE_MAP` have corresponding page components
- [ ] No routes in `src/App.tsx` bypass `canAccessPath()` check
- [ ] NAV_ITEMS filtering uses consistent `ROUTE_MODULE_MAP` logic
- [ ] Admin role gets access to all active modules (verified in test)
- [ ] New signup users see AccessDenied until permission assigned
- [ ] TypeScript build passes: `npm run build`

---

## Related Files

- [src/App.tsx](../../../src/App.tsx) — Route guards and ROUTE_MODULE_MAP
- [src/pages/AdminPage.tsx](../../../src/pages/AdminPage.tsx) — User permission assignment
- [public.modules](../../../local_folder/backups/full_database.sql) — Authoritative module list
- [CURRENT_STATE.md](./CURRENT_STATE.md) — Role and permission defaults

---

**Last Updated by:** GitHub Copilot  
**Next Review Date:** 2026-06-22
