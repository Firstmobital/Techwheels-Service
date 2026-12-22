# DRIVER-001 — Driver Module (Pickup & Drop Operations)

**Plan ID:** DRIVER-001  
**Created:** 2026-12-11  
**Status:** Phase 1 live on production (DBL-0197 VERIFIED 2026-12-11); Phase 2 (API layer) done; Phase 3 (mobile driver app) built, awaiting device run-through; Phase 4 (web coordinator) built, DBL-0198 live on production (VERIFIED 2026-12-11); Phase 5 (customer WhatsApp) built, DBL-0199 live on production (VERIFIED 2026-12-11), edge function `driver-trip-notify` deployed, 5 templates submitted to Meta (pending approval), sending off; Phase 6 (driver ops & reports) built, DBL-0201 live on production (VERIFIED 2026-12-12); Phase 7 (cutover & docs) done 2026-12-12. All 7 phases built; open go-live items listed under Phase 7 notes  
**Supersedes:** VEHICLE-PICKUP-001


## Context

Drivers are today a thin layer on top of `service_bookings`:

| What exists | Where | Problem |
|---|---|---|
| `service_bookings.driver_name` (free-text name) + `pickup_required` / `drop_required` / `pickup_address` | DB (migration `20260630120000_add_cre_driver_to_service_bookings.sql`) | Driver identified by **name string**, not employee code; no trip status of its own |
| Web **Driver Management** (`/driver-management`, module `driver_management`) | `src/pages/DriverManagementPage.tsx` | Assign driver by name, table/board view, print sheet, CSV. Statuses like `Out for Pickup`/`Vehicle Picked Up` are styled but **nothing ever sets them** |
| Mobile **Driver Tasks** tab (module `driver_tasks`) | `mobile/src/app/(tabs)/driver-tasks.tsx` | **Read-only**; downloads *every* booking (`fetchDriverServiceBookingsLegacyFull`) and filters by fuzzy name match on the client |
| Driver discovery | `employee_master.role` contains `DRIVER` (`src/lib/businessRoles.ts`), `users.role = 'driver'` | Duplicated filter logic in DriverManagement/Telecalling/ServiceBooking |
| Reception source `Driver Pickup` | `src/pages/ReceptionPage.tsx:42`, `mobile/src/app/(tabs)/reception.tsx:28` | Label only — no workflow |
| Older plan VEHICLE-PICKUP-001 | `docs/Implementation_plans/webversion/categories/reception/active/` | Reception-only, never started; superseded by this plan |

**Security gap:** `user_can_view_service_bookings()` (`supabase/migrations/20261110120000_...`) does not include `driver_tasks`, so a pure driver either sees nothing or (if given `driver_management`) sees and can edit *all* bookings.

**Goal (user decisions):** a full driver module — trip workflow with GPS + audit, inspection proof (photos/odometer/fuel/signature), customer WhatsApp notifications, and driver ops & reports. Trips come from **service bookings and Reception "Driver Pickup"**. Drivers use the **mobile app only** and the DB returns **only their own trips**; coordinators use the web.

---

## Architecture

New hub tables (do not keep overloading `service_bookings`):

```
service_bookings (pickup/drop flags) ─┐
                                      ├─► driver_trips  ◄── coordinator assigns (web)
service_reception_entries            ─┘        │           driver executes (mobile)
  (source = 'Driver Pickup')                   ├─► driver_trip_events   (immutable audit, GPS)
                                               ├─► driver_trip_photos   (autodoc bucket + Drive)
                                               └─► WhatsApp notify (edge fn)
driver_duty_log (on/off duty, start/end KM)
```

One row in `driver_trips` = one leg (`trip_type = 'pickup' | 'drop'`). A booking with pickup+drop produces two rows; the drop leg starts `pending` until the vehicle is marked ready.

### Tables (one migration, DBL-numbered, e.g. `supabase/migrations/2026121xxxxxxx_driver_module_DBL_0197.sql`)

**`driver_trips`** — `id`, `dealer_code` (DEFAULT `my_dealer_code()`), `trip_type`, `booking_id` FK→service_bookings (nullable), `reception_entry_id` FK→service_reception_entries (nullable), `reg_number`, `model`, `customer_name`, `customer_phone`, `address`, `gps_lat/lng` (parsed from address), `branch`, `scheduled_at`, `driver_employee_code`, `driver_name` (denormalised), `status`, `odometer_start/end`, `fuel_level_start/end`, `customer_signed_name`, `remarks`, timestamps per milestone (`assigned_at`, `started_at`, `reached_at`, `picked_at`, `completed_at`, `cancelled_at`), `created_by`, `created_at`, `updated_at`.
Unique partial indexes: one active trip per `(booking_id, trip_type)` and per `(reception_entry_id, trip_type)`.

**Status machine** (CHECK + enforced in RPC):
```
pending → assigned → accepted → en_route → reached → inspected → in_transit → completed
                                                     (pickup: completed = handed over at workshop)
                                                     (drop:   completed = delivered to customer)
any non-completed → cancelled  (coordinator/admin only)
```

**`driver_trip_events`** — insert-only audit: `trip_id`, `event_type`, `from_status`, `to_status`, `actor_id`, `actor_name`, `gps_lat/lng/accuracy`, `metadata jsonb`, `created_at`. No UPDATE/DELETE policies.

**`driver_trip_photos`** — mirror `bodyshop_intake_vehicle_photos` pattern: `trip_id`, `stage` (`pickup`/`drop`), `photo_type` (`front|rear|left|right|odometer|fuel|damage|signature|other`), `storage_bucket` DEFAULT `'autodoc'`, `storage_path`, `drive_url`, `drive_file_id`, GPS, `captured_by`, `captured_at`; max-20-per-stage trigger.

**`driver_duty_log`** — `employee_code`, `dealer_code`, `duty_date`, `on_duty_at`, `off_duty_at`, `start_km`, `end_km`, GPS at on/off.

### Sync into trips (DB triggers, SECURITY DEFINER)
- `sync_driver_trips_from_booking()` on `service_bookings` INSERT/UPDATE of `pickup_required, drop_required, pickup_address, driver_name, appointment_date, booking_time, status`: upsert pickup/drop legs; map legacy `driver_name` → `employee_code` via `employee_master` (+ `employee_has_business_role(role,'DRIVER')`); booking `Cancelled` → cancel non-completed legs.
- `sync_driver_trips_from_reception()` on `service_reception_entries` where `lower(trim(source)) = 'driver pickup'`: link to a matching booking trip (same normalised reg, ±7 days) else create a pickup leg; source changed away → cancel if not yet picked.
- Backfill: one-off insert of trips for open bookings with pickup/drop + driver (appointment ≥ today − 7).
- **Back-sync for compatibility:** trip status changes write a mapped status back to `service_bookings.status` (`en_route`→`Out for Pickup`, pickup `completed`→`Arrived`, drop `en_route`→`Out for Drop`, drop `completed`→`Completed`) so existing booking pages/reports keep working.

### Write path = RPCs only (drivers never UPDATE tables directly)
- `driver_trip_assign(trip_id, employee_code, scheduled_at)` — coordinator (`has_module_modify('driver_management')`).
- `driver_trip_transition(trip_id, to_status, gps_lat, gps_lng, accuracy, metadata jsonb)` — validates allowed transition, caller is the assigned driver (`user_has_employee_code(driver_employee_code)`) or coordinator; requires proof before `inspected` (≥4 vehicle photos + odometer; signature photo before `completed`); writes event + milestone timestamp + booking back-sync.
- `driver_mark_ready_for_drop(booking_id | reception_entry_id)` — SA/coordinator; moves drop leg `pending → assigned` (if driver pre-set) and notifies coordinator.
- `driver_duty_toggle(on boolean, km int, gps…)`.
- `list_my_driver_trips(p_from date, p_to date, p_cursor…)` — paginated, own trips only.

### RLS & RBAC
- New module row `driver_tasks` in `public.modules` (exists in mobile code but check seed) — driver app; `driver_management` stays the coordinator module.
- `driver_trips` / events / photos SELECT: `dealer_code_in_scope(dealer_code) AND (is_admin() OR has_module_view('driver_management') OR (has_module_view('driver_tasks') AND user_has_employee_code(driver_employee_code)))`.
- Photos INSERT: assigned driver or coordinator; storage path convention `driver-trips/{dealer}/{trip_id}/{stage}/…`.
- Remove the need to give drivers `driver_management`; `service_bookings` RLS stays untouched (drivers no longer read it).

---

## Implementation phases

### Phase 1 — Database & security
- Migration (tables, indexes, CHECKs, triggers, RPCs, RLS, module seed, backfill) + paired read-only check `supabase/sql_checks/<same-ts>_driver_module_DBL_0197_checks.sql` (with mandatory "Execution:" header).
- Rollback file under `supabase/sql_checks/rollback/`.
- Ledger row in `docs/shared/reference/DB_CHANGE_LEDGER.md` (PROPOSED) per `DB_CHANGE_PROTOCOL.md`; plan doc `docs/Implementation_plans/webversion/categories/operations/active/DRIVER-001_DRIVER_MODULE_PLAN.md`; mark VEHICLE-PICKUP-001 superseded.
- Apply only with your explicit go-ahead (Supabase MCP), then refresh `full_metadata.sql`.

### Phase 2 — API layer
- `src/lib/api/driverTrips.ts` (web) using `ApiResult`/`ok`/`fail` from `src/lib/api/types.ts`: `listTrips(filters)`, `getTrip(id)` (+events+photos), `assignDriver`, `cancelTrip`, `markReadyForDrop`, `listDrivers()` (single shared helper replacing duplicated filters in `DriverManagementPage`, `TelecallingPage`, `ServiceBookingPage`).
- `mobile/src/lib/api/driverTrips.ts`: `listMyTrips`, `transition`, `uploadTripPhoto` (reuse `mobile/src/lib/autodocStorage.ts` + `postUniversalDriveUpload.ts`), `toggleDuty`. Replace `driverTasksPage.ts` / `fetchDriverServiceBookingsLegacyFull` usage.
- Shared pure logic (status machine, allowed transitions, labels, booking-status mapping) in `src/lib/driverTripStatus.ts` mirrored to `mobile/src/lib/driverTripStatus.ts` (web-mobile parity rule in `CONTRIBUTING.md`).

### Phase 3 — Mobile driver app (primary driver surface)
- Rework `mobile/src/app/(tabs)/driver-tasks.tsx`: duty on/off header (start/end KM), Today / Upcoming / Done tabs from `list_my_driver_trips`, card with big next-action button, call/WhatsApp/maps (keep existing helpers; GPS via `parseLocationDetails`).
- New `mobile/src/app/driver-trips/[id].tsx` step wizard:
  Accept → Start (en route, GPS) → Reached (GPS) → Inspection (front/rear/left/right/odometer/fuel/damage photos via `expo-camera`/`expo-image-picker`, `mobile/src/app/job-cards/[id]/capture-photo.tsx` pattern; KM + fuel inputs) → Customer signature (new `SignaturePad` on `react-native-svg`, saved as PNG photo type `signature`) → In transit → Complete (handover at workshop / delivered).
- GPS on every transition via `mobile/src/utils/locationService.ts#getMobileLocation`.
- Offline: queue transitions/photos through `mobile/src/lib/backgroundSync.ts` / `offlineStorage.ts` so poor signal doesn't block the driver.
- `useStaffAllowedModules.ts`: keep `users.role = 'driver'` → `driver_tasks`; driver role lands directly on Driver Tasks.

### Phase 4 — Web coordinator (upgrade `DriverManagementPage.tsx`)
- Read from `driver_trips` instead of `service_bookings`; Pickup / Drop queues; status KPI strip driven by real statuses; assign by **employee code**; schedule time; cancel.
- Trip detail drawer: timeline from events (with map links per GPS point), photo gallery + signature, KM/fuel.
- Driver board: per-driver live status (on/off duty, current trip, last GPS ping).
- Keep CSV export and print sheet.
- `ServiceBookingPage.tsx` / Reception: show trip status badge; add **"Ready for Drop"** action for SA (`src/pages/ServiceAdvisorPage.tsx`) calling `driver_mark_ready_for_drop`.

### Phase 5 — Customer WhatsApp notifications
- DB `AFTER INSERT` on `driver_trip_events` (assigned, en_route, picked, completed) → `pg_net` call to new edge fn `supabase/functions/driver-trip-notify/index.ts`, modelled on `wa-staff-task-notify` / `send-whatsapp` (cron-secret pattern from `booking-source-sync`).
- Templates: driver assigned (name + phone + slot), driver on the way, vehicle picked up / reached workshop, vehicle delivered. Add to `docs/META_WHATSAPP_TEMPLATES.md`; require Meta approval before enabling (feature flag in dealer settings).
- Idempotency: `notified_at` per event to avoid duplicate sends.

**Phase 5 as built (decisions):**
- User choices: Hinglish; driver name + mobile in the message; 5 moments — pickup driver assigned, pickup driver on the way (`en_route`), pickup completed (reached workshop), drop `in_transit` (out for delivery), drop completed (delivered).
- Queue is `driver_trip_events` itself (`notify_kind`, `notify_status`, `notify_attempts`, …). The edge function claims rows with `FOR UPDATE SKIP LOCKED` before sending, so each event is sent at most once; failed sends retry after 5 min (max 3), stuck `sending` reclaimed after 10 min, pending older than 2 h skipped as `stale`.
- Poke via `pg_net` from an AFTER INSERT trigger (same unauthenticated "process queued rows only" pattern as `invoke_send_chat_push`, so `verify_jwt = false` is safe); cron sweep every 5 min as safety net. Trigger errors are caught, so a trip step never fails because of WhatsApp.
- Feature flag `wa_agent_config.driver_trip_notify_enabled` (default off) instead of dealer settings — Meta credentials live in `wa_agent_config`. While off, queued events are skipped, not held.
- Outbound text logged to `wa_messages` only for customers who already have a `wa_conversations` row (does not start AI-agent conversations).
- Meta no longer accepts the template field `rejection_reason` (now `rejected_reason`; error #100). Fixed 2026-12-11 in `driver-trip-notify` and in the shared `wa-template-submit` (v21), which also gained a login check: caller's JWT verified by Supabase, then admin or `has_module_modify` on `wa_agent` / `task_management` / `driver_management` (delete: admin or `wa_agent` delete). Verified on production: no token, junk token and forged admin token all get 401. `wa-staff-task-notify` fixed the same way and deployed as v6 (also ships the repo's status refresh + template-id memo, which v5 lacked; both inactive today because `staff_task_assigned_v1` is approved and the id is already saved).

### Phase 6 — Driver ops & reports
- Reports under `/reports` (follow `test:report-catalogue` catalogue pattern): trips per driver/day, on-time % vs `scheduled_at`, pickup TAT (assigned→completed), drop TAT (ready→delivered), KM per day from duty log, cancellations, missing-proof trips.
- SQL view/RPC `driver_trip_report(p_from, p_to, p_branch)`; same calculation shown on mobile for the driver's own monthly summary (parity).
- Incentive input export (trips completed, on-time %) for payroll — data only, no payroll formula change in this plan.

### Phase 7 — Cutover & docs
- Retire client-side name matching once backfill is verified; keep `service_bookings.driver_name` written for legacy screens.
- Update `docs/shared/reference/MODULE_ROUTE_CONTRACT.md`, `CURRENT_STATE.md`, `docs/shared/active/CHANGE_LOG.md`.

---

## Critical files

Create: migration + sql_check + rollback (Phase 1), `src/lib/api/driverTrips.ts`, `mobile/src/lib/api/driverTrips.ts`, `src/lib/driverTripStatus.ts` (+ mobile mirror), `mobile/src/app/driver-trips/[id].tsx`, `mobile/src/components/driver/SignaturePad.tsx`, `supabase/functions/driver-trip-notify/index.ts`, report page, `scripts/driver-trip-status.harness.ts`, plan doc.
Modify: `src/pages/DriverManagementPage.tsx`, `mobile/src/app/(tabs)/driver-tasks.tsx`, `mobile/src/hooks/useStaffAllowedModules.ts`, `src/pages/ServiceAdvisorPage.tsx`, `src/pages/ServiceBookingPage.tsx`, `src/pages/TelecallingPage.tsx` (shared `listDrivers`), `src/App.tsx` (only if a report route is added), `package.json` (harness script), docs ledger.

## Verification
1. **DB**: run paired sql_checks — tables/RLS/policies exist; backfill counts match open pickup/drop bookings; trigger tests: booking with pickup+drop → 2 legs; reception `Driver Pickup` → links/creates leg; `Walk-in` → none; booking cancelled → legs cancelled.
2. **RLS**: impersonate a driver JWT (SQL `set_config('request.jwt.claims', …)`) → sees only own trips, cannot transition someone else's trip, cannot skip states, cannot `inspected` without photos.
3. **Logic harness**: `npx tsx scripts/driver-trip-status.harness.ts` (transition table, booking-status mapping, report math).
4. **Build**: `npm run build`, `npm run lint`, `npm run mobile:typecheck`.
5. **Web E2E** (Playwright, pre-installed Chromium): coordinator assigns a driver, sees timeline/photos update.
6. **Mobile**: Expo run-through of full pickup → workshop → ready-for-drop → delivered on a test booking; verify booking status back-sync and WhatsApp test send to an internal number.

---

## Execution status

| Phase | Status | Evidence |
|---|---|---|
| 1 — Database & security | **Applied to production and verified 2026-12-11** (DBL-0197); metadata snapshot refresh pending | `supabase/migrations/20261211210000_driver_module_DBL_0197.sql`, checks `supabase/sql_checks/20261211210000_driver_module_DBL_0197_checks.sql`, rollback `supabase/sql_checks/rollback/20261211210000_driver_module_rollback_DBL_0197.sql` |
| 2 — API layer | **Done 2026-12-11** | `src/lib/driverTripStatus.ts` (+ identical `mobile/src/lib/driverTripStatus.ts`), `src/lib/api/driverTrips.ts`, `mobile/src/lib/api/driverTrips.ts`, `scripts/driver-trip-status.harness.ts` (`npm run test:driver-trip-status`, 102 checks incl. SQL parity) |
| 3 — Mobile driver app | **Built 2026-12-11** — typecheck clean; device run-through on a test booking still to do | `mobile/src/app/(tabs)/driver-tasks.tsx`, `mobile/src/app/driver-trips/[id].tsx`, `mobile/src/components/driver/SignaturePad.tsx`, `mobile/src/lib/driverTripOutbox*.ts` (vitest 9 tests), `mobile/src/lib/driverTripContact.ts` |
| 4 — Web coordinator | **Built 2026-12-11** — tsc, lint, vite build clean; DBL-0198 (trip chips) **applied to production and verified 2026-12-11**; metadata snapshot refresh pending | `src/pages/DriverManagementPage.tsx` (rewritten on `driver_trips`), `src/components/driver/DriverTripDrawer.tsx`, `src/components/driver/DriverTripChips.tsx`, `src/hooks/useDriverTripBadges.ts`, `src/lib/driverTripUi.ts`; chips + Ready for drop on `ServiceAdvisorPage.tsx` and `ServiceBookingPage.tsx`; harness now 122 checks |
| 5 — Customer WhatsApp | **Built 2026-12-11** — tsc, lint, vite build, deno check clean; harness 157 checks; DBL-0199 **applied to production and verified 2026-12-11** (9/9 checks). Edge function `driver-trip-notify` **deployed 2026-12-11** (v2, verify_jwt off; smoke call returns `disabled`). 5 templates **submitted to Meta 2026-12-11**, pending approval. Not sending until: templates approved, toggle on | `supabase/migrations/20261211230000_driver_trip_whatsapp_DBL_0199.sql` (+ checks, rollback), `supabase/functions/driver-trip-notify/index.ts` + `messages.ts`, `src/components/driver/DriverTripWhatsAppPanel.tsx`, `src/lib/api/driverTripWhatsApp.ts`, drawer timeline status, `docs/META_WHATSAPP_TEMPLATES.md` § Driver trip updates |
| 6 — Driver ops & reports | **Built 2026-12-12** — tsc, lint, vite build clean; harness 183 checks; report catalogue harness OK; DBL-0201 local PG16 dry run (numbers match seeded trips, access tests, checks 6/6, rollback + re-apply). DBL-0201 **applied to production and verified 2026-12-12** (6/6 checks, smoke tests as admin / driver / anon) | `supabase/migrations/20261212100000_driver_trip_report_DBL_0201.sql` (+ checks, rollback), `src/lib/driverTripReport.ts` (+ identical mobile copy), `src/lib/api/driverTripReport.ts`, `src/pages/reports/drivers/`, `mobile/src/app/(tabs)/driver-tasks.tsx` (This month card) |
| 7 — Cutover & docs | **Done 2026-12-12** — production cutover checks (read-only) clean; no client code matches drivers by name; docs updated | `docs/shared/reference/MODULE_ROUTE_CONTRACT.md`, `docs/shared/reference/CURRENT_STATE.md`, `docs/shared/active/CHANGE_LOG.md` |

### Phase 1 implementation notes (decisions made while building)
- **Per-leg status flow** (same status names, different order):
  - pickup: `pending → assigned → accepted → en_route → reached → inspected → in_transit → completed`
  - drop: `pending → assigned → accepted → inspected → in_transit → reached → completed` (drop opens only after `driver_mark_ready_for_drop`)
  - driver may decline `assigned → pending`; coordinators cancel via `driver_trip_cancel`.
- **Proof gates:** `inspected` needs front/rear/left/right photos + odometer; signature photo + signer name before pickup `in_transit` / drop `completed`. Coordinators can bypass with `metadata.override_reason` (logged).
- **Dealer code:** `service_bookings` has none, so booking trips use the caller's dealer, else the booking creator's, else the driver's link; trips with NULL dealer stay visible to coordinators.
- **Visibility:** a user always sees trips assigned to their own employee code (no extra permission needed); coordinators need `driver_management` view.
- **Photos:** bucket `autodoc`, path `{dealer_code}/driver-trips/{trip_id}/{stage}/...` (existing storage policies already allow it).
- **Before go-live:** drivers need an active `user_employee_links` row (7 of 11 DRIVER employees have one as of 2026-12-11).

### Phase 2 implementation notes
- **Shared rules** (`driverTripStatus.ts`): step order, labels, driver's next action, proof needed per step, booking-status mapping, photo path builder, IST date helpers. The harness parses the DBL-0197 SQL and fails if the TS copy drifts from it, or if the web and mobile copies differ.
- **Web API** (`src/lib/api/driverTrips.ts`, exported from `src/lib/api`): `listDriverTrips(filters)`, `listDriverTripsForBookings`, `getDriverTripDetail` (timeline + signed photo URLs), `assignDriverTrip`, `cancelDriverTrip`, `markReadyForDrop`, `transitionDriverTrip` (coordinator; `override_reason` to bypass proof), `listDrivers`, `listDriverDutyLogs`, `listLatestTripPings`.
- **Mobile API** (`mobile/src/lib/api/driverTrips.ts`): `listMyDriverTrips`, `getMyDriverTripDetail`, `transitionMyDriverTrip`, `uploadDriverTripPhoto` (storage upload + `driver_trip_add_photo`; removes the file if the server refuses it), `getMyOpenDuty`, `toggleMyDuty`.
- **Driver list unified:** Telecalling and Service Booking now use `listDrivers()` (DRIVER business role only), the same rule the DB uses to link a booking's driver to its trip. Service Booking previously also accepted any role text containing "DRIVER", which could pick a driver the trip would silently not link to. Driver Management page moves over in Phase 4.
- **Deferred:** Google Drive copy of trip photos (storage only for now); offline queue (Phase 3).

### Phase 3 implementation notes
- **My Trips** (`driver-tasks` tab, module `driver_tasks`): duty card (on/off duty with start/end KM + GPS), Today / Upcoming / Done (last 7 days) tabs, one card per leg with the next action, Maps / Call / WhatsApp. No more downloading every booking and matching on driver name.
- **Trip screen** (`/driver-trips/[id]`): one card per step — accept/decline → start → reached → inspection (front/rear/left/right required, odometer/fuel/damage/other optional, odometer KM, fuel level, remarks) → customer signature + signer name → in transit → handed over / delivered. Buttons stay disabled until the same proof the server demands is captured; timeline of events at the bottom.
- **Offline outbox:** every photo and step is first saved on the phone (`driver_trip_outbox_v1` in AsyncStorage, photo files copied into the app's document folder) and then sent in order. A network failure keeps the rest for later (sent on screen focus, pull-to-refresh, and when the phone comes back online); a server refusal is dropped and shown to the driver. The screens show the status the trip will have once the queue is sent.
- **Signature:** drawn with `react-native-svg` and saved as an `.svg` file (`photo_type = signature`), so no new native package and no app-store build is needed; the web shows it as a normal image in Phase 4.
- **GPS:** best effort per step (8 s max, falls back to last known position); a missing fix never blocks the driver.
- **Not changed:** drivers still reach My Trips from the home tile; no automatic landing redirect for the driver role.

### Phase 4 implementation notes
- **Driver Management** now reads `driver_trips` (one row per leg) instead of `service_bookings`:
  - Status cards (click to filter): Unassigned, To start, On the road, Waiting for vehicle, Done, Late to start.
  - Date presets Today (plus trips still open from earlier days), Tomorrow, 7 days, All open, or a chosen date; driver / type / branch / status filters; search.
  - Assign by employee code (only active DRIVER employees, the same rule the DB enforces); the driver is locked once the trip has started.
  - Trip drawer: driver + schedule (IST), KM / fuel / signer, photo + signature gallery, timeline with a GPS link per step, Ready for drop, Cancel (reason), and a coordinator step override that needs a reason (logged in the timeline).
  - Driver board: one column per driver with today's duty (on/off, KM), current trip and last GPS point; plus an Unassigned column.
  - CSV export and print sheet kept (now per leg); auto-refresh every minute.
- **Trip chips elsewhere:** Service Booking (status column + detail panel) and Service Advisor (vehicle column) show pickup/drop chips and a **Ready for drop** button. It appears once the vehicle is at the workshop (pickup leg done, or no pickup leg) and the drop is not yet released.
- **DBL-0198** (`driver_trip_badges`): those pages' users cannot read `driver_trips` (RLS is coordinators + own driver only), so this read-only function returns status fields only. Applied to production 2026-12-11 (3/3 checks pass). If it is ever rolled back, the chips simply stop showing and the pages keep working.
- Booking-page driver dropdown (by name) is unchanged; the DB sync trigger maps the name to the employee code.
- SA rows are reception entries, so SA chips show trips linked to that entry (source “Driver Pickup”, or a booking trip linked by registration within ±7 days).

### Phase 6 implementation notes
- **One calculation:** `driver_trip_report_core()` (not callable by clients) feeds both `driver_trip_report()` (web Reports > Drivers > Driver operations; admin or `driver_management` view; dealer scope as RLS; range up to one year) and `driver_my_trip_summary()` (mobile My Trips "This month" card on the Done tab; the signed-in driver's own employee code only, no dealer filter).
- **Definitions (shown on the report):**
  - Trip date = IST date of the scheduled time (created time if unscheduled).
  - On time = pickup reached / drop delivered no later than scheduled + grace (default 30 min, choice of 15/30/45/60 on the web; mobile always 30). Only completed trips with a scheduled time count.
  - Pickup time = assigned → completed; drop time = ready for drop → completed.
  - Duty KM = end KM − start KM from the duty log (closed shifts with end ≥ start); trip KM = odometer end − start.
  - Missing proof = completed trip without the 4 side photos, odometer reading, signature photo or signer name, or completed by a coordinator override.
  - Branch filter matches the branch name prefix (Sitapura also covers "Sitapura PV"); with a branch chosen, duty KM covers drivers who had trips in that branch.
- **Incentive export:** one CSV row per driver (trips completed, pickups, drops, cancelled, on-time counts and %, duty days, duty KM, trip KM, missing-proof trips). Data only; no payout formula.
- **Access change:** the `/reports` route now also opens for `driver_management` users, who see only the Drivers category. Every other category still needs the `reports` module (P&L still needs its own permission). Driver Management has a "📊 Driver report" button.

### Phase 7 implementation notes (cutover)
- **Client-side name matching is gone.** Mobile My Trips reads `list_my_driver_trips` by employee code (Phase 3); Driver Management reads `driver_trips` and assigns by employee code (Phase 4); Telecalling / Service Booking pick from `listDrivers()` (active DRIVER employees only, the same rule the DB uses). `service_bookings.driver_name` is still written on purpose for legacy screens; the DB trigger maps it to the employee code.
- **Production cutover checks 2026-12-12 (read-only):**
  - Open bookings with pickup/drop (from 7 days ago onward): 1, all have their trip leg (0 missing).
  - Open bookings whose driver name does not map to an active DRIVER employee: 0. Trips whose booking names a driver but the trip has none: 0.
  - Duplicate active driver names (would make name mapping ambiguous): 0.
  - Older bookings: 43 bookings (Jul–Aug 2026, status still open) name driver "ANKIT" (`3000840_DR1`, inactive employee). They are outside the trip window and get no trip; left as is (historical data, not a cutover issue). Closing those bookings is a data clean-up decision for the service team.
  - Active drivers: 11, of which 6 have no login linked (`user_employee_links`), so they cannot use My Trips yet.
- **Go-live checklist (owner: service management):**
  1. Link the 6 drivers' logins in Employee Master.
  2. Run one real trip end to end on a phone (Phase 3 device run-through), including offline.
  3. Fix trip #1's date (scheduled 11 Jul 2027).
  4. When Meta approves the 5 templates: Sync status on WA Agent, then switch on `driver_trip_notify_enabled`.
  5. Ship the mobile update (My Trips, This month card) to drivers; deploy web from `main`.

### Phase 8 — Service Booking is the pickup request (built 2026-12-22, DBL-0252 applied and verified 2026-12-22)
- **Owner decision:** the pickup request comes from the service booking; its details show in the driver app.
- **Why:** on 2026-12-22 production had 165 trips, none assigned and only 1 with an address. Reception "Driver Pickup" entries (616 in 90 days) are made once the vehicle has arrived, so trips opened too late.
- **Booking form / Telecalling:** pickup needs address, date and time. The booking detail panel shows what is still missing.
- **Driver app:** service type, complaint, special request, SA, CRE, workshop, alternate phone; Maps uses the customer's GPS pin; tapping a notification opens the trip.
- **Reception:** "Driver Pickup" no longer opens a pickup leg without a booking; the drop leg stays.
- **Telecalling fix:** the `telecalling` edge function inserted columns `service_bookings` does not have (`appointment_time`, `chassis_no`, `service_centre`), so no booked call became a booking (1,032 booked calls without one). Fixed and deployed 2026-12-22 (v36); old calls are not backfilled.
- **Go-live:** done 2026-12-22: DBL-0252, `telecalling` v36, `driver_tasks` permission for the 5 drivers with a login (DR2, DR3, DR5, DR6, DR8). Open: deploy web, ship the mobile update, logins for the other 6 drivers, drivers allow notifications.

### Phase 8b — Weak signal and spoken remarks (built 2026-12-22, DBL-0253 VERIFIED live)
- **Owner request:** drivers must not wait for photo uploads; remarks can be spoken, with both the recording and its text kept.
- **Queue:** `driverTripOutbox.ts` keeps photos, recordings and steps on the phone and sends them in order: when signal returns, when the app opens, every 30 seconds while something waits, and by a background task (Android, about every 15 minutes, timing decided by the phone). iPhones send while the app is open.
- **Voice:** `driver_trip_voice_notes` + edge function `driver-voice-transcribe` (`gpt-4o-transcribe`, language Hindi, key from `wa_agent_config`). Recordings go to OpenAI. Text is stored as spoken; the recording is the original.
- **Go-live order:** DBL-0253, then `driver-voice-transcribe`, then web and app update, then a new app build for the mic. The app update must not go out before DBL-0253: its photos would wait in the queue.
- **Known limit:** opening the app without signal after the login has expired can still ask for login; queued items stay on the phone.

### Phase 8c — Handover and reception inward (built 2026-12-22, DBL-0254 VERIFIED live)
- **Driver:** the last pickup step asks who took the vehicle (reception, SA, SM, floor in-charge of that workshop, or a typed name). The list is kept on the phone for weak signal.
- **Reception:** cars handed over, and cars on the way, that have no reception entry in the last 30 days. Which desk sees a car: the receiver's location, else the booking's workshop. A car entered by hand leaves the list.
- **Entry:** filled from the trip (registration, model, fuel, owner, phone, KM, source); service type is mandatory; the saved entry is linked to that pickup and its return trip.
- **Go-live order:** DBL-0254 before the web and app update.

- **Next:** Phase 9 service form at pickup; Phase 10 workshop handover to SA; Phase 11 return with driver payment collection (owner confirmed drivers will collect; process to be given).

### Phase 9 — Tracker, road KM and driver payments (built 2026-12-22, DBL-0255 VERIFIED live, web live, app not released yet)

- **Owner decisions:** ₹ per road KM, editable by admin; two workshops (Sitapura, Ajmer Road); a driver may take a pickup himself and the coordinator may assign; only an admin approves; only the cashier pays; everything under Conveyance Expenses.
- **Trip taken:** `driver_trip_claim` locks the row, so the first tap wins. The app lists free pickups and ready drops of the last 3 days, without the customer's phone.
- **Location:** GPS at "pickup done" (drop: at delivery). Without it the "reached" GPS, then the booking pin; both are flagged on the tracker.
- **Road KM:** one way, `driver-route-distance` edge function, one Google call per trip, retried every 5 minutes. No key: trips wait. The coordinator can type the KM with a reason; it is marked "typed" up to the Cash Book.
- **Money:** `sent → approved → paid`, or `rejected`; reversing the voucher makes the trips payable again. A trip can be in one live payment only. A rate change affects only trips not yet sent.
- **Limits:** a payment goes to the Cash Book of the trip's workshop. Ajmer Road has no Cash Book, so its trips cannot be sent until one is set up. Workshop pins were taken from staff-photo GPS and need an admin's check.
- **Go-live order:** DBL-0255 → deploy `driver-route-distance` → web → app update → admin enters Google key, rate and confirms pins. The web opens on the tracker, so it must not go live before DBL-0255.

### Phase 9b — Drop ready from the floor, duty removed (built 2026-12-22; its database file is superseded by Phase 10; applied by mistake and undone by DBL-0257)

- **Duty:** removed from the app and the web driver board on the owner's request. `driver_duty_log` and its report tab stay for old records.
- **Ready for drop:** `technician_assignments.work_status = 'completed'` marks the car's existing drop trip ready (`ready_for_drop_by = 'mechanical_floor'`). Cars without a drop trip, cars with a gate pass and body shop cars (not on this floor) are not touched; the "Ready for drop" button stays for them. The floor save is never blocked.
- **Opened again:** the mark is taken back while the trip is pending, assigned or accepted, only if the floor set it.
- **First run:** cars completed in the last 3 days without a gate pass are marked ready; older ones stay with the coordinator.

### Phase 10 — Drag and drop board (built 2026-12-22, DBL-0256 VERIFIED live)

- **Owner decisions:** assign and remove by drag and drop; at most 2 trips per driver at a time; no change once the pickup is done; handover at the workshop is "Task done"; a car completed on the floor comes to Unassigned as a green card with the pickup driver's name; only cars a driver brought in are dropped, plus drop-only cars, which the coordinator adds by hand.
- **Limit:** counted in the database for board, booking form and driver app. A drop whose car is not ready, and a pickup whose car Reception already has, do not count. If the chosen driver is full when the car becomes ready, the drop goes to Unassigned.
- **Floor:** `technician_assignments.work_status = completed` releases the drop; reopening the work takes it back. A floor save never fails because of a trip. Bodyshop floor is not connected.
- **Go-live order:** DBL-0256 → web. The app needs no change for these rules.

### Phase 11 — Ready car goes to its pickup driver (built 2026-12-22, DBL-0258 VERIFIED live)

- **Rule:** drop ready and no driver chosen → the pickup driver of the same job, if he is an active driver with a free place (2 at most). A driver the coordinator chose earlier keeps it.
- **Full driver:** the car stays in Unassigned and comes to him when a trip of his ends, longest waiting first, for 3 days. Not when it was taken away from him or he declined it.
- **App:** the drop shows under Today and the phone is told, already in the installed app. The green mark on the card needs the next app update.
