# Current Project State Snapshot

Snapshot Date: 2026-06-18
Snapshot Basis: Code and dump audit only (no inferred/assumed behavior)

## Audit Source Set

- Web app runtime and route contract:
	- `src/App.tsx`
	- `package.json`
- Mobile runtime and route contract:
	- `mobile/src/app/_layout.tsx`
	- `mobile/src/app/index.tsx`
	- `mobile/src/app/(tabs)/_layout.tsx`
	- `mobile/src/app/job-cards/_layout.tsx`
	- `mobile/package.json`
- Database authority:
	- `local_folder/backups/full_database.sql` (authoritative schema + data dump)
	- `local_folder/backups/chunks/full_database.sql.part_*` (access mirror for large-file reads)

## Web Version (Audited)

### Stack and Runtime

- App framework: React 19 + TypeScript + Vite 8.
- Router: react-router-dom 7.
- Backend client: @supabase/supabase-js 2.103.3.

### Auth and Access Model

- App shell uses authenticated gating and permission loading before protected views.
- Protected routes use module-gated checks through `RequireAccess` and `ROUTE_MODULE_MAP`.
- Permission scope is evaluated per route module key.

### Public and Auth-Flow Routes

- `/` (login entry flow)
- `/signup`
- `/forgot-password`
- `/auth/callback`
- `/reset-password`
- `/verify-preview`
- `/c/:token` (complaint customer portal)

### Protected Route Surface

- `/home`
- `/import`
- `/reports`
- `/reports/:categoryId`
- `/reports/:categoryId/:reportId`
- `/reports/parts/parts-stock-discipline` (Parts category; report id `parts-stock-discipline` — Stock Discipline & Reorder)
- `/settings`
- `/admin`
- `/reception`
- `/service-advisor`
- `/floor-incharge`
- `/sa-tracker`
- `/bodyshop-tracker`
- `/bodyshop-floor`
- `/technician`
- `/payroll`
- `/autodoc`
- `/autodoc/:id`
- `/complaints`
- `/bodyshop-repair`
- `/ew-reminder`
- `/service-booking`
- `/wa-agent`
- `/parts-spm`
- `/busy`

### Module Keys Used by Web Route Gating

- `job_cards`
- `reports`
- `employees`
- `admin`
- `autodoc`
- `reception`
- `service_advisor`
- `floor_incharge`
- `sa_tracker`
- `bodyshop_tracker`
- `bodyshop_floor`
- `technician`
- `payroll`
- `complaints`
- `bodyshop_repair`
- `bodyshop_recovery`
- `ew_reminder`
- `service_booking`
- `wa_agent`
- `busy`

### Reception Operational Identity and SA Scope

- `/reception` remains protected by the existing `reception` module permission in the app shell.
- Employee Master Business Role `RECEPTION` is the web receptionist identity token.
- Non-admin Reception scope resolves through the existing authenticated user -> active `user_employee_links` -> active `employee_master` relationship in current dealer context. The receptionist identity must resolve to exactly one normalized non-empty Employee Master location.
- Reception advisor candidates are active SA-role Employee Master rows in the same location, followed by the existing service-department and EV/PV filters. Vehicle round-robin suggestions and revisit advisor retention use the same scoped candidate set, so hidden cross-location assignments are not accepted.
- Admin users bypass the receptionist identity/location operational filter.
- Dedicated Reception edits require Reception MODIFY and authorize by the receptionist's single active Employee Master location for both the existing entry and the newly selected SA. Other Reception-capable users retain the existing dealer-scoped update path; this does not alter table RLS policies or general dealer tenancy enforcement.
- Missing mapping, missing `RECEPTION` role, inactive Employee Master identity, missing location, or multiple mapped Reception locations fail closed with explicit setup guidance.

### Profit & Loss (ACCOUNTS-003, added 2026-11-26; not part of the audit above)
- Reports -> Profit & Loss, visible to admins and holders of module `pnl_report` (covers all branches).
- Tables `pnl_settings`, `pnl_expense_heads`, `pnl_expense_entries` (+ history), `pnl_recurring_expenses`; `pnl_expenses` is read-only legacy; RPC `pnl_payroll_cost`. Salary reuses Payroll (`computeEmployeeMonth`), live calculation for admins only. Management estimate; nothing is read from or posted to Busy. Details: ACCOUNTS-003 plan.

### Cash Book (ACCOUNTS-004, DBL-0198 + DBL-0200, applied 2026-12-11; not part of the audit above)
- Route `/cash-book`, module `cash_book` (view / modify per branch via `user_employee_links` → `employee_master.location`); admins see every branch, reverse entries and use Settings.
- Tables `cash_book_branches`, `cash_book_voucher_series`, `cash_book_heads`, `cash_receipt_sources`, `cash_book_entries` (append-only, reversals only), `cash_book_import_batches`, `cash_book_advance_allocations`; view `cash_book_balance`. Authenticated users can only SELECT (RLS); all writes go through `cash_book_*` RPCs that write `audit_logs`.
- Cash receipts in `accounts_mechanical_payment_lines` and `bodyshop_settlement_lines` (customer receipts) post automatically through AFTER triggers from the branch's `auto_post_from` date (Sitapura: 2026-12-01); edits, deletes and bodyshop reversals are followed by reversal entries. November 2026 comes from the Tally cash ledger import. Sitapura opening ₹2,16,067 on 2026-11-01.
- Payroll: cash-book advances create `payroll_advances`; salary recoveries mark that month's schedule row applied (`cash_book_entry_id`); `payroll_finalize_month` caps instalments at the outstanding amount and `payroll_unlock_month` keeps cash-book rows. Details: ACCOUNTS-004 plan.
- Branches (DBL-0200): admins add a branch in Settings with `cash_book_create_branch` (opening cash, dates, holding limit, bank and the starting prefix / number / zero padding of its RCPT, PYMT and CNTR series; prefixes unique across branches and types) and remove one with `cash_book_delete_branch` only while it has no entries or Tally import (reason required; snapshot kept in `audit_logs`). A branch with history is stopped by unticking Active. `cash_book_context` returns `entry_count` per branch.

### Insurance Renewal Accounts (IRA-001, DBL-0239 applied 2026-12-17; edge functions deployed; not part of the audit above)
- Route `/insurance-renewal-accounts/*`, module `insurance_renewal_accounts` plus capability modules `ira_accounts`, `ira_accounts_manager`, `ira_insurance_manager`. Salespersons see own cases; staff see their branch (`employee_master.location`) or all with `finance_all_branches`.
- Money rule: balance = max(0, expected − verified − approved discount); verified comes only from `ira_allocations` (bank match, direct-to-insurer or cash receipt confirmed by accounts). Screenshots/claims and promised refunds never reduce it.
- DBL-0239 is applied on production: the four module rows exist, and users see the module once granted in Admin → Modules. Payment Inbox sync is linked (DBL-0241, token in Vault; no secrets to set). Old note: the secrets `PAYMENT_INBOX_URL` and `PAYMENT_INBOX_SERVICE_KEY` were needed on the edge functions. Details: `docs/web/modules/insurance-renewal-accounts/reference/IRA_MODULE_FLOW_AND_BUSINESS_LOGIC.md`.

### Driver module (DRIVER-001, DBL-0197 / 0198 / 0199 / 0201, applied 2026-12-11..12; not part of the audit above)
- **Source of truth:** `driver_trips` (one row per pickup or drop leg) with `driver_trip_events` (timeline + GPS), `driver_trip_photos` (bucket `autodoc`, `{dealer}/driver-trips/{trip}/{stage}/…`) and `driver_duty_log`. Drivers are matched by **employee code**, never by name on the client. Clients only SELECT (RLS: coordinators + the trip's own driver); every change goes through `driver_*` RPCs that enforce the step order and proof (4 side photos + odometer before inspection; signature + signer name before pickup in-transit / drop delivered; coordinator override needs a reason).
- **Bookings stay in sync:** Service Booking / Telecalling still write `service_bookings.driver_name` (legacy screens read it). DB triggers create/update the trip legs and map the name to an active DRIVER employee code (`driver_resolve_employee_code`); trip steps push the booking status back. Reception "Driver Pickup" entries also create trips.
- **Web:** `/driver-management` (module `driver_management`); trip chips + Ready for drop on Service Booking and Service Advisor via read-only `driver_trip_badges` (DBL-0198); Reports > Drivers > Driver operations via `driver_trip_report` (DBL-0201; admin or `driver_management`, dealer-scoped) with payroll incentive input CSV (data only).
- **Mobile:** My Trips tab (`driver_tasks`), trip screen `/driver-trips/[id]`, offline outbox, This month card via `driver_my_trip_summary` (same calculation as the web report).
- **Customer WhatsApp (DBL-0199):** five Hinglish templates for pickup assigned / on the way / at workshop, out for delivery, delivered; queued on trip events and sent by edge function `driver-trip-notify`. Off until the templates are approved and `wa_agent_config.driver_trip_notify_enabled` is switched on.
- Details: `docs/Implementation_plans/webversion/categories/operations/active/DRIVER-001_DRIVER_MODULE_PLAN.md`.

## Mobile Version (Audited)

### Stack and Runtime

- Expo SDK: 54.0.35.
- React Native: 0.81.5.
- Router: expo-router 6.
- Backend client: @supabase/supabase-js 2.103.3.

### Root Navigation Containers

- Auth stack: `mobile/src/app/(auth)/...`
- Main tabs stack: `mobile/src/app/(tabs)/...`
- Job cards stack: `mobile/src/app/job-cards/...`

### Session Redirect Logic

- Authenticated users redirect from index to `/(tabs)/home`.
- Unauthenticated users redirect from index to `/(auth)/login`.

### Visible Bottom Tabs

- `home`
- `search`
- `new`
- `alerts`
- `profile`

### Additional Registered Tab Screens (Hidden From Bottom Tab)

- `import`
- `reports`
- `autodoc`
- `settings`
- `admin`
- `floor-incharge`
- `reception`

### Job Card Flow Routes

- `job-cards/create`
- `job-cards/[id]`
- `job-cards/[id]/jobcard`
- `job-cards/[id]/edit`
- `job-cards/[id]/damage`
- `job-cards/[id]/capture-photo`
- `job-cards/[id]/panel-selector`
- `job-cards/[id]/panel-photos`
- `job-cards/[id]/estimate`
- `job-cards/[id]/submit`
- `job-cards/photos`

### Customer Portal / Accidental Bodyshop Flow

Customer routes under `mobile/src/app/(customer)/` include:
- `index` — customer home with two primary service entries: **Accidental Repair** and **General Service**.
- `documents` — "Needed from you" accidental-repair checklist. Customers can upload required claim documents from Camera, Gallery, or Files, plus guided vehicle-damage photos.
- `tracker` — customer-facing 18-stage bodyshop tracker with current-stage status, customer action prompts, customer/workshop upload counts, survey/floor/QC/billing/DO/delivery visibility.
- `estimate` — customer estimate review and approve/reject decision.
- `invoices` — billing, settlement and payment visibility.
- `gatepass` — final dealership clearance / gate pass.
- `feedback`, `helpdesk`, `complaint`, `booking`, `my-bookings` — support and service follow-up flows.

Accidental customer uploads are linked to the existing bodyshop case:
- Edge function: `customer-portal-upload`
- Customer API wrapper: `mobile/src/lib/api/customerBodyshopUploads.ts`
- Documents persist to `bodyshop_repair_card_documents`.
- Damage photos persist to `bodyshop_intake_vehicle_photos`.
- Existing bodyshop repair-card boolean document flags are updated when a customer document upload completes.
- Upload access uses the custom customer session token and a service-role Edge Function; the app receives short-lived signed upload tickets rather than direct service-role credentials.

## Database Authority Snapshot (Audited From full_database.sql)

### Dump Authority and Access Mirror

See `docs/shared/reference/DATABASE_TRUTH.md` for the full, current Database Authority Hierarchy. As of 2026-06-29, schema/object-metadata questions are authoritative via `supabase/backups/full_metadata.sql` first; this section's snapshot (taken 2026-06-18, basis below) remains a historical audit of `full_database.sql` and should be re-audited if precise current counts are needed.

- Secondary/full-evidence authority: `local_folder/backups/full_database.sql`.
- Access mirror (of the file above only): `local_folder/backups/chunks/full_database.sql.part_*`.
- Observed dump size at snapshot time: ~85 MB total (chunked into five parts).

### Object Counts in Authority Dump

- `CREATE TABLE`: 120
- `CREATE VIEW`: 3
- `CREATE FUNCTION`: 126
- `CREATE TABLE public.*`: 78

### Module and Navigation Seed Data

- `public.modules` seeded rows: 21
- `public.nav_groups` seeded rows: 5
- Nav groups in seed data:
	- Mechanical
	- Bodyshop
	- CRM
	- Reports
	- Admin

### Confirmed Public Domain Tables (Key Surface)

- Access and governance: `users`, `modules`, `nav_groups`, `user_module_permissions`, `user_employee_links`, `audit_logs`, `income_role_scope`.
- Reception/service flow: `service_reception_entries`, `service_bookings`, `service_booking_followups`.
- Core import/reporting data: `job_cards`, `open_job_cards`, `job_card_closed_data`, `service_invoice_data`, `service_invoice_order_data`, `service_vas_jc_data`.
- Parts domain: `part_master`, `service_parts_order_data`, `service_parts_consumption_data`, `service_parts_stock_snapshot_data`, `service_jc_parts_data`.
- AutoDoc domain: `vehicles`, `panels`, `panel_photos`, `documents`, `estimate_rows`, `autodoc_panel_master`, `autodoc_rate_cards`, `autodoc_rate_rows`.
- Complaints domain: `complaint_tickets`, `complaint_activity`, `complaint_messages`, `complaint_attachments`, `complaint_notifications`, `complaint_access_links`, `complaint_sla_policies`.
- Bodyshop domain: `bodyshop_repair_cards`, `bodyshop_assignments`, `bodyshop_floor_support_assignments`, `bodyshop_intake_vehicle_photos`, `bodyshop_repair_card_documents`, `settings_bodyshop_surveyors`.
- Technician domain: `technician_assignments`, `technician_earnings_settings`, `sa_earnings_settings`.
- Payroll domain: `payroll_compensation`, `payroll_attendance`, `payroll_advances`, `payroll_advance_schedules`, `payroll_months`, `payroll_entries`, `payroll_adjustments`, `payroll_employee_incentives` (percentage or fixed amount lines; snapshot `payroll_entries.incentive_amount`), `payroll_security_settings` (hash only; not client-selectable), `payroll_security_grants`, `payroll_security_attempt_state`. Month lock/unlock is RPC-only (`payroll_finalize_month`, `payroll_unlock_month`). Non-admin payroll writes require `payroll_has_security_grant()`.
- Warranty domain: `warranty_amc_data`, `warranty_claim_settlement_report_data`, `warranty_fsb_data`, `warranty_goodwill_data`, `warranty_part_wc_data`, `warranty_updation_claim_data`, `warranty_wc_data`.
- WhatsApp domain: `wa_templates`, `wa_messages`, `wa_campaigns`, `wa_campaign_contacts`, `wa_followup_queue`, `wa_followup_steps`, `wa_conversations`, `wa_agent_config`, `auto_service_reminders` (added 2026-06-29 — tracks automated WhatsApp service-reminder sends; `wa_agent_config` gained matching `auto_reminder_*` config columns in the same migration), `post_service_feedback_messages` / `post_service_feedback_cre_queue` (all responded + CRE-rated rows for CRE UI) / `post_service_feedback_cre_unrated` (DBL-0081: successfully sent messages with `effective_rating` null for CRE calling) / `post_service_feedback_cre_due_today`, `post_feedback_bot_data` (bot work items; DBL-0049 routes eligible low-rating open CRE rows via `source_feedback_message_id`). Note: genuine 1–10 PSF rating migration (`DBL-0106`, `20261127140000_post_service_feedback_ten_star_rating.sql`, `1–4` Poor/Red, `5–7` Average/Amber, `8–10` Positive/Green, Needs Follow-up `≤7★`, Positive `≥8★`, legacy 5-star transition via `request_rating_scale` + `psfRating.ts`) is authored and isolated-verified (`PROPOSED`, awaiting coordinated production apply/deploy alongside Meta Flow `psf_10_star_v2`).

## Removed Native Surfaces (2026-09-28)

The following surfaces were removed from the repository as of commit SHA TBD:

### Root Capacitor Android project (dead — removed)

- `android/` — Capacitor native Android wrapper for the web app. No production release path; never published to Play Store under this path.
- `capacitor.config.json` — Capacitor config (`com.techwheels.service`, `webDir: dist`).
- `eas.json` (root) — EAS build stub for the root Capacitor project (not `mobile/eas.json`).
- `app.json` (root) — Expo/EAS stub for the root Capacitor project (`tw.techwheels.mobile`; not the production app ID).
- Root `package.json` scripts removed: `cap:sync`, `cap:open`.
- Root `package.json` dependencies removed: `@capacitor/android`, `@capacitor/app`, `@capacitor/cli`, `@capacitor/core`.
- `src/pages/CustomerPortalPage.tsx` — removed the dead `@capacitor/app` back-button listener that was only active inside the removed Capacitor WebView; browser `popstate` fallback retained.

### Standalone Bodyshop Capacitor app (prototype — removed)

- `bodyshop/` — standalone Vite + React DOM + Capacitor 8 app (`com.techwheels.bodyshop`). Android-only prototype; never published to any store. Customer UX is being ported to `mobile/` via MOBILE-011.
- Root `package.json` scripts removed: `bodyshop:dev`, `bodyshop:build`.

### Bodyshop APK CI workflow (removed)

- `.github/workflows/build-bodyshop-apk.yml` — automatic debug APK build on every push to main; deleted.

### Mobile CI workflow (updated)

- `.github/workflows/mobile-customer-ci-ota.yml` — renamed to `mobile-customer-ci.yml`; automatic production OTA job removed. Mobile CI now validates only (TypeScript check + native-dep check). Production OTA and native builds are explicit operator commands via `mobile/package.json`.

### Current supported native app

- `mobile/` — Expo 54 + React Native, `com.techwheels.service`, EAS. Production releases are explicit operator commands; git commits trigger validation only.
- Release commands: `ota:prod:all`, `ota:prod`, `ota:prod:ios`, `build:prod:android`, `build:prod:apk`, `build:prod:ios`.
- Web Bodyshop module (`src/` routes `/bodyshop-tracker`, `/bodyshop-floor`, `/bodyshop-repair`) is unaffected and remains active.

## Change Control Notes

- This file is the current-state snapshot authority for runtime surface and DB object baseline.
- Do not infer behavior that is not visible in code or dump artifacts.
- Keep detailed route/module/schema facts here; avoid duplicating them in docs root indexes.