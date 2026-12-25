# Bodyshop Repair Tracker redesign (9 steps)

Status: **Phase 1 written and tested locally, migrations not applied.** Branch `claude/inspiring-allen-edams8`.

## Decisions (owner, 12 Dec 2026)

1. Active cards at old stage 17/18 received before 1 Nov 2026 with no delivery are closed as **Delivered**
   (970 cards on 12 Dec). Marked with `closed_by_migration_at`; undo SQL in the migration header.
   Newer ones stay active and show under Data problems.
2. Role mapping (employee_master roles; admin is always allowed):

   | Tracker role | Existing role(s) |
   |---|---|
   | Advisor | `SA`, `SERVICE ADVISOR` (also `SSA`) |
   | Insurance coordinator | `SURVEY`, `SURVEYOR` |
   | Floor supervisor / incharge | `FLOOR_INCHARGE` |
   | Accounts (EDP) | `EDP`, `SSA`, `SENIOR SERVICE ADVISOR` |
   | Manager | `BODYSHOP_MANAGER` + platform admin |

   Owner roles per step are stored in `bodyshop_step_settings.owner_roles` and can be changed in Settings.
3. The 181 cards with no customer type get no payment type and are listed under Data problems
   (15 of them are still active after the closure).
4. Phase 7: read approval scans with the existing OpenAI key (vision model), and reuse the
   existing mailbox feed for DO e-mails where possible. To be confirmed before building.
5. (12 Dec, after phase 7) **The invoice comes before re-inspection.** Step 6 is now "Make the invoice"
   and step 7 "Re-inspection", so the surveyor gets the invoice with the "car ready" email. Step 6 asks for
   an uploaded invoice copy (insurance cars); step 7 starts with "Re-inspection email sent to surveyor".
   Old stages 14 (re-inspection) and 15 (invoice) both map to step 6. Cash/FOC skip steps 3, 4, 7, 8.
6. (31 Dec, DBL-0269) **Re-inspection comes before the invoice again** (replaces decision 5).
   Step 6 is "Re-inspection" (Insurance coordinator, insurance only, 600 min) and step 7 "Make the invoice"
   (Accounts (EDP), every payment type, 240 min). Step 6 items: re-inspection email sent to the surveyor
   (estimate and photos; the invoice copy only if one already exists), re-inspection done, "Parts entry done"
   and "Final labour amount" (both filled on the car screen, saved by `bodyshop_save_reinspection_extras`,
   both needed to leave step 6). Old stage 14 → step 6, 15 → step 7 (cash/FOC: 14 and 15 → step 7).
   Cash/FOC skip steps 3, 4, 6, 8; steps 1, 2, 5, 7, 9 apply to every payment type; Accounts money steps 7, 8, 9.
   New customer message `reinspection` at step 6 (insurance); "invoice being made" moves to step 7 and
   "invoice done" to step 8.

## How it fits the existing system

- **Old stages stay.** The stage-v2 triggers keep computing `current_stage` / `operational_stage` (1–18) and
  writing stage history, so existing reports keep working. `step` (1–9) is derived from the stage by
  `bodyshop_step_for_stage()` and logged in `bodyshop_step_moves` (how = web / app / automation / system / migration).
- **Payment type vs customer group.** `customer_type` mixed both. New `payment_type` (insurance/cash/foc) and
  `customer_group` (individual/firm) columns; the `aa_bodyshop_payment_type_sync` trigger keeps the legacy
  column in step both ways. The web helper `setPaymentTypeAndGroup()` writes all three.
- **Rollout switch `bodyshop_step_config.gates_enforced`.**
  - `false` (default, while the old screen is in use): `step` simply follows the old stage.
  - `true` (switch on when the new screen goes live): automation may only move a car forward through a
    complete checklist, one step at a time, and never moves it back. Manual moves always need a complete
    checklist (`bodyshop_move_step`).
- **Time limits are in working minutes.** One working day = 9 am – 7 pm = 600 minutes, and Sunday counts.
  The prompt's limits are read as: 2 h, 4 h, 4 h, "48 hours" = 2 working days, "3 days" = 3 working days,
  "24 hours" = 1 working day, 4 h, "72 hours" = 3 working days, "24 hours" = 1 working day. All editable in Settings.
- **Holds** use the existing `hold_reason_code` / `hold_started_at` columns and the existing
  `bodyshop_hold_events` log (filled by its trigger). The step clock subtracts hold time.
- **Invoice and DO** stay in `bodyshop_settlements` (Accounts data); the step checklist only reads them.
- **Alerts** are queued in `bodyshop_alert_log` (`status = 'pending'`). Phase 7 adds the sender (app push via
  `chat_push_outbox` + WhatsApp templates, repeat every 4 h) and the cron that refreshes `step_status`.

## Checklist items (gates)

Items are defined per step in `bodyshop_step_settings.required_items` (editable). Items the database can check
from the card are ticked automatically; the rest are ticked by hand until later phases make them automatic:

| Hand-ticked for now | Becomes automatic in |
|---|---|
| Before-photo / after-photo of each panel | Phase 3 (photo panels) |
| Sent to surveyor, DO copy, short-payment reasons | Phase 4 (money) |
| Delivery photo, "car ready" WhatsApp | Phase 3 / 7 |

`approved_parts` currently checks the existing approved-parts text; phase 3/7 switches it to confirmed
approval lines read from the scan.

## Data checks

- Job card: `^JC-MBTPLT-JP[12]-\d{4}-\d{6}$` (matches every real card on 12 Dec; the 22 that don't are junk/test).
- Registration: Indian format incl. BH series.
- Customer name: tested against all production names. "Junk" (blocked on save): fewer than 3 letters, digits or
  symbols (individuals), the same letter 3 times in a row, test words, a 5+ letter word with no vowel.
  "Suspect" (Data problems only): an 8+ letter word with very few different letters.

## Phases

| # | Phase | Status |
|---|---|---|
| 1 | Data + rules | Written, 233 SQL (all phases) + 23 TS + 11 notify checks pass locally. **Migrations to apply by owner.** |
| 2 | Tracker web screen | Built at `/bodyshop-repair/board` (`src/pages/bodyshopRepair/`), from `mockup-reference/Main.dc.html`. Classic page stays the default and gains a "Try the new 9-step tracker" link; board cards open `/bodyshop-repair?card=<id>`, "+ Receive a new car" opens `/bodyshop-repair?new=1`. Without the migration the board falls back to steps from the old stage and shows a banner. Manager control / Settings tabs are placeholders until phase 5. |
| 3 | Car screen | Built at `/bodyshop-repair/board/car/:id` (`CarDetailPage.tsx`, `CarSections.tsx`, `useCarDetail.ts`, `src/lib/api/bodyshopCarDetail.ts`), from `mockup-reference/CarDetail.dc.html`. Board cards open it. Works here: checklist with hand ticks, move on (gate), move back with reason, hold / end hold, promised delivery change with reason, customer told share, payment type + customer group, cancel repair. Shown read-only: photos and documents, survey and parts, floor team, QC / re-inspection, invoice / DO / short payment, customer message queue, merged history (step moves, promised changes, holds, optional old 18-stage changes). Other edits link to the classic view, which stays complete. Not yet: OCR'd approval lines (phase 7), money editing (phase 4), before/after photo pairs per panel (no panel tag in the photo table yet). |
| 4 | Money | Built into the car screen (`CarMoney.tsx`). Invoice and DO save through the existing `upsert_bodyshop_settlement_header` (same DMS check, reason when the amount differs, permissions and recalculation as the classic Billing tab), with "Fill from DMS invoice". Paint & material / consumables via `bodyshop_save_invoice_extras`. DO copy upload, DO date and email date on the step-8 `do_copy` item. Short payment = invoice − DO; reasons (8 fixed reasons + note) saved by `bodyshop_save_short_payment`, refused unless they add up (±₹1); old sets kept as replaced; summary also written to `short_settlement_reason`. Gate: `short_payment_reasons` now ticks itself; `matches_dms` compares with the live DMS invoice. Accounts (EDP) staff who may capture billing but not edit cards can now tick and move on at the money steps 7, 8 and 9 (6, 8 and 9 before DBL-0269) (`bodyshop_step_can_act`, `bodyshop_step_accounts_move_on`). Payments received / refunds / DO release lines stay in the classic view. |
| 5 | Manager control + Settings | Built as the two manager tabs of the tracker (`ManagerControl.tsx`, `TrackerSettings.tsx`), from `mockup-reference/Control.dc.html` and `Settings.dc.html`. **Manager control:** period picker; tiles (average days in → out vs target 5, steps on time vs 90%, promised delivery missed, QC fails + most common defect, short payment total + top reason); by-step table (cars now, overdue now, average working time without holds, limit, on-time %); overdue cars with alert counts; holds by reason with longest hold and who clears it; advisors (active, overdue, car in → estimate, share told before repair, data problems); floor team per person and role (jobs now, done, QC fails); surveyors (cars, car in → survey, invoice → DO, short %); data-problem fix list grouped by problem, each car linking to its car screen. All from one read-only RPC `bodyshop_manager_control` (new migration DBL-0206), manager only, card RLS applies. New data problem: invoice ≠ DMS invoice. **Settings:** step limits in hours/days (working time), applies-to per payment type (steps 1, 2, 5, 7, 9 fixed; 1, 2, 5, 6, 9 before DBL-0269), due-soon preview; switches for working hours, pause on hold, app/WhatsApp alerts, advisor move back, promised-date reason, owner check and the rollout switch "block until checklist done" (`gates_enforced`); shop hours, due-soon %, repeat interval, receive photos; checklist items per step can be switched off (kept, so they can come back) or added (ticked by hand); data-check rules; customer WhatsApp messages, DO-from-email and morning-summary settings (stored now, used by phase 7) with a summary preview from today's numbers; change history with names. Not yet: hours vs standard time for the floor team (no standard hours stored), "DO email not matched" (phase 7). |
| 6 | App screens | Two new app screens (Expo, `mobile/`), from `mockup-reference/AppReceive.dc.html` and `AppFloor.dc.html`. **Receive a car** (`mobile/src/app/bodyshop-receive/[id].tsx`): step clock, 8 photo slots (Front … Chassis no.; saved like the web intake photos, the slot is in the file name), claim form scan, job card no. with the format check, RC / licence / policy scans, customer group, payment type, promised date (reason when it changes), "Left: …" line and "Move to Step 2" through the database gate. Opened from the Bodyshop Repair card detail when the card is at step 1 (the link only shows once the 9-step update is installed). **My jobs today** (`mobile/src/app/(tabs)/bodyshop-my-jobs.tsx`, new home tile for people with Floor Work rights): my cars with Due soon / Waiting for denter / Ready for you / On hold, Start ▶ (blocked until the earlier job is done), Done ✓ (opens the existing Floor Work job, which asks for photos and completes it; new deep link) and Problem… (Need a part / Found extra damage / Colour not matching / Booth not free / Other → car on hold, whole-team alert). Server side: new migration DBL-0207 with `bodyshop_my_floor_jobs`, `bodyshop_floor_start_role`, `bodyshop_floor_report_problem` and the `bodyshop_floor_role_events` log. App logic in `mobile/src/lib/bodyshopSteps/appSteps.ts` (11 unit tests). Uses only native modules the app already has, so it can ship as an over-the-air update. Not yet: "standard hours" per job and the panel list per job (not stored yet). |
| 7 | Automation | New migration DBL-0208 (`20261219140000_bodyshop_steps_v1_automation.sql`) and two edge functions. **Customer WhatsApps** (car received, cash estimate ready, insurance approved, repair started, promised date changed, car ready) are queued by database triggers, once per car, and only when the Settings switch for that message is on. **Team alerts:** every 10 minutes (`bodyshop-automation-tick` cron, shop hours only) overdue cars are queued for the whole bodyshop team and repeat every 4 h (setting); cars on hold are skipped. **Morning summary** at the set time (default 9am): active, overdue, due soon, on hold, ready, promised today, data problems. Sender `supabase/functions/bodyshop-notify` uses the existing Meta WhatsApp setup (`wa_agent_config`, `wa_templates`): 8 new templates are added as drafts and must be approved by Meta (Settings → WhatsApp sending → Send to Meta), and nothing goes out on WhatsApp until `bodyshop_notify_enabled` is switched on there. Staff alerts also go as app notifications through the existing push outbox. Every message and its result is in `bodyshop_alert_log` and on the car screen. **Approval-copy reading:** uploading the surveyor's approval copy queues a reading by OpenAI (`gpt-4o`, the key already in `wa_agent_config`) in `supabase/functions/bodyshop-doc-read`; the car screen shows the amount, lines, depreciation and excess with claim / reg. checks, and only writes the approved amount or parts list when someone presses "Use". **DO from the mailbox:** the existing insurance DO email feed (`insurance_recon_events`) is matched to the car; the car screen offers the emailed DO amount ("Use in the form"), the step-8 "DO copy" item ticks itself when a DO email matches, and DO emails of the last 30 days that match no car show as a data problem for Accounts. The DO amount is never written automatically. Not yet: reading DO PDFs, customer replies. |
| 7b | Re-inspection email | New migration DBL-0209 (`20261219150000_bodyshop_steps_v1_reinspection_email.sql`); steps 6 and 7 swapped in DBL-0204 (see decision 5) and swapped back in DBL-0269 (decision 6: re-inspection is step 6, invoice step 7; the email no longer needs the invoice). **Invoice copy:** new document key `doc_invoice`, uploaded in the Invoice box (step 6); the step-6 item "Invoice copy uploaded" ticks itself. **Email:** in "Quality check & re-inspection" on the car screen, "Prepare the email…" fills the surveyor's address from the surveyor list (matched by phone, then name; else the address last used for that surveyor), lets you add copies, your name and phone and a note, and choose photos (newest after-repair photos from Floor Work first, receiving photos as fallback; max 20 photos and 25 MB with the invoice). It is sent through the existing `send-transactional-email` function (Resend), with the invoice copy and photos as attachments; nothing is sent if any attachment cannot be fetched (new optional `require_all_attachments`, plus `cc`, in that function). Every try is logged in `bodyshop_surveyor_emails`; a sent email ticks "Re-inspection email sent to surveyor" (hand tick when it was sent another way). Accounts can send it right after making the invoice. Builder: `src/lib/bodyshopSteps/reinspectionEmail.ts`; UI: `SurveyorEmail.tsx`. |
| 8 | 9-step tracker is the only tracker | 13 Dec 2026 (owner: "make the new 9-step tracker the default, remove the old tracker"). The classic page `src/pages/BodyshopRepairPage.tsx` is removed; `/bodyshop-repair` now redirects (`RepairTrackerRedirect.tsx`): `?card=<id>` opens the car screen, `?q=` / `?new=1` / `?tab=` go to the board. Every edit the classic page had for a car is now on the car screen, saving the same columns the same way (through `updateRepairCard`, so the operational-stage write guard and the database triggers still apply): **Survey & approval** (`CarSurveyForm.tsx`: survey date, surveyor from the surveyor list, survey status / hold remark, approval copy upload → customer app approval, status and "send again", approved amount, approved parts list in the classic JSON); **job card, customer, estimate & claim** and **documents** (`CarIntakeForms.tsx`: job card no. and KM through Reception's `bodyshop_save_reception_jc_km`, customer name / phone / insurer / policy, estimate amount + file, claim intimation no. + time, document upload / replace / approve / reject with reason); **car photos** at receiving; **extra approvals** (approval photo, approve / reject per part, other JSON keys kept); **re-inspection** record; **payments received** (the existing `BodyshopSettlementPanel`, DO and customer payment); **parts ordered & 360° details** (the existing `BodyshopDashboardFieldsPanel`); **restore a cancelled repair** (admin RPC). "+ Receive a new car" is a form on the board (`NewCarDialog.tsx`). Each checklist item's button jumps to its form; floor team, floor work done, QC and extra damage open the Floor car page; gate pass opens Accounts. Helpers: `src/lib/api/bodyshopCarEdits.ts`, pure parsing in `src/lib/bodyshopCarEditsParse.ts` (19 checks: `npm run test:bodyshop-car-edits`). Files uploaded from the car screen (documents and car photos) are copied to Google Drive through `universal-drive-upload`, and opening a car copies up to 10 of its files not yet on Drive, as the classic page did. RC, DL and Aadhaar with both sides uploaded have "Print front + back" (the classic merged 1-page print). Decided not to carry over (owner asked Claude to decide, 13 Dec 2026): the classic 18-stage list views and their Excel (the board has its own Excel and report; two views of the same cars confuse), and the 45-second background Drive back-fill of job card scans (no job card scan is waiting for Drive; uploads now sync when made). No database change. **In-row actions:** checklist rows act in place (`CarQuickActions.tsx`, `carQuickKeys.ts`): upload items open the file picker (car photos, claim form, RC, DL, policy, approval copy, invoice copy); a file waiting for a check shows "Approve the file"; value items (job card no., estimate, claim intimation, survey date, surveyor, approved amount) open a small box; "Floor and team assigned" sends the car to Floor 2 / Floor 3. **Pre-merge review fixes:** the database still enforces the old 18 operational stages (write guard), so the car screen works within them: saving the estimate also records `estimation_approved_by` (old stage 7; "Approve estimate" button if it could not); "Send to Floor 2 / 3" is back (the Floor page lists only cars with a floor; cash / FOC get today's survey date and status approved first, as old stage 9 needs them); a refusal names what is missing in plain words (`src/lib/bodyshopStageBlock.ts`, e.g. which documents must be approved before the estimate: claim form, RC, policy, DL, Aadhaar, PAN, and for a firm GST, company PAN, bank details); a document uploaded before its tick is allowed is kept and shows "Waiting for check"; a new file over an existing one needs a fresh check (classic rule); extra-approval photos go under the dealer folder (storage rule), get a photo row and a Drive copy; documents and extra approvals are re-read before saving; forms keep unsaved typing when another part saves (`useDraft.ts`); customer name / phone are read-only (Reception owns them); insurer is the catalog list; the admin pre-billing waiver is kept on the car screen for the one account the database allows; "Restore" shows for admins only; recon / recovery links open the car directly. Then (owner approved, DBL-0215, applied 13 Dec 2026): the write guard lets documents, estimate, estimate approval, claim and survey be saved in any order; only the floor and later stages still wait for the old stages (a car goes to the floor once old stages 1–9 are done, including the claim form, RC, policy, DL, Aadhaar and PAN approved). |
| 8b | Gaps & health back | 25 Dec 2026 (owner: "bring back Gaps & health"). It was lost when the classic page was removed (phase 8). Now a tab (`?tab=gaps`, `GapsHealth.tsx`) for everyone who can open the tracker, plus a tile with this month's count. Same RPC `list_bodyshop_dms_missing_on_tracker`: job card not on tracker, extra DMS visit, wrong job card, reception without a card, placeholder job card, invoice blank / wrong. The two insurer DO gaps (mapped / unmapped) were removed on 25 Dec 2026 at the owner's request: `listTrackerGaps` drops those rows, the RPC still returns them. Opens on "This month" because all time takes about 7 s (limit 8 s). Invoice gaps are always listed (the classic page hid them behind a tick box). Row actions: Start intake, Create from DMS (`bodyshop_bootstrap_visit_from_dms_gap`), open the car. From DBL-0308 the list also covers April and May 2026 (346 accident job cards that are only in `job_card_closed_data`; `psf_revenue_dms` starts in June). Those rows show "Before the tracker was used" in place of the create buttons, so no old customer gets a "car received" message. Admins also get the Data health counts. **Note:** making a card queues the customer's "car received" message (DBL-0263), also for a car already invoiced; the Create from DMS form warns about it. No database change. |

## Files (phase 1)

- `supabase/migrations/20261219100000_bodyshop_steps_v1_schema.sql` (DBL-0204)
- `supabase/migrations/20261219110000_bodyshop_steps_v1_close_stale_cards.sql` (DBL-0205)
- `supabase/reports/bodyshop_steps_v1_dryrun.sql`
- `supabase/tests/bodyshop_steps/*`
- `src/lib/bodyshopSteps/` (steps, clock, data checks; dependency-free so mobile can copy it)
- `src/lib/api/bodyshopSteps.ts` (RPC wrappers)
- `scripts/bodyshop-steps.harness.ts`
