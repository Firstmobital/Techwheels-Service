# Bodyshop Floor v2 — Step 5 "Repair on the floor"

Mockups: `mockup-reference/floor/` (FloorBoard, FloorCar, FloorTeam).
Database: `supabase/migrations/20261220100000_bodyshop_floor_v2.sql` (DBL-0210, **not applied**).

## Jobs and rules

| # | Job | Who | Column |
|---|-----|-----|--------|
| 0 | Assign a team | Floor incharge | Waiting for a team |
| 1 | Denting | Denter + helper (together) | Denting |
| 2 | Painting | Painter + helper | Painting |
| 3 | Fitting & electrical | Technician | Fitting & electrical |
| 4 | Rubbing & polish | Rubbing | Rubbing & polish |
| 5 | EDP (estimate update) | EDP — a tag, does not block QC | — |
| 6 | Quality check | Floor incharge | Quality check → Ready for re-inspection |

Jobs 3 and 4 were swapped on 17 Dec 2026 (DBL-0238, owner: "rubbing and polish is done after fitting and
electrical"). Before that, job 3 was rubbing & polish and job 4 fitting & electrical. The order lives only in
`bodyshop_floor_role_pipeline_step` and `bodyshop_floor_job_key`; `_bodyshop_floor_status_core` picks each job's
roles by job key.

All rules live in `bodyshop_floor_status_of`; the web and app only draw what it returns.
Limits (working minutes) are placeholders in `bodyshop_step_config.floor_limits` until the owner sets them.

## Phase log

1. **Data and rules** — migration, status function, actions, local tests (233 + 60 checks), read-only
   dry run (`supabase/reports/bodyshop_floor_v2_dryrun.sql`).
2. **Floor board** (`/bodyshop-floor`) — `src/pages/bodyshopFloor/FloorBoardPage.tsx`, helpers in
   `src/lib/bodyshopFloor/board.ts`, data in `src/lib/api/bodyshopFloor.ts`, Excel in
   `src/pages/bodyshopFloor/floorExport.ts`. Tiles, incharge tiles (from the team data), search, floor
   pills, show filter, 7 columns, rules strip, Download Excel, refresh every 2 minutes.
   - Until DBL-0210 is applied the page shows the classic floor page unchanged (the board call is
     missing → fallback). `/bodyshop-floor?classic=1` always opens the classic page; team assignment
     stays there until the car screen (phase 3).
   - Excel: one row per car shown, with the tracker report's floor columns (incharge, denting, painting,
     rubbing, technician, EDP, days on floor / in shop) plus current job, job status, job timing, Step 5
     status, hold reason / note, not-needed reasons, last QC, crew counts.
   - Test: `npm run test:bodyshop-floor` (no database).
3. **Car on the floor** (`/bodyshop-floor/car/:id`) — `src/pages/bodyshopFloor/FloorCarPage.tsx`, helpers in
   `src/lib/bodyshopFloor/car.ts`. Board cards open it.
   - Header: car, type, current job clock, Now / Next, floor, incharge (change), damage size (set), time on
     the floor (Step 5 clock), when it came on the floor.
   - Jobs table in order: worker + helper pickers (same staff list as the classic page, usual people for
     the job first), "Not needed" with a reason, status, time; done jobs can't be changed. EDP as a tag row;
     QC row.
   - Side boxes: put on hold / take off hold (floor reasons incl. paint booth, colour mismatch), extra damage
     (new `bodyshop_floor_report_extra_damage` in DBL-0210: hold + note + team alert, same as the app),
     quality check pass / fail (defect, job to redo, note), manager-only exception with a reason.
   - History on the floor (`bodyshop_floor_history_for`): when, what, app / edited / system, who.
   - Until DBL-0210 is applied it shows a note with links to the full car record and the classic page.
4. **Team load** (`/bodyshop-floor?tab=team`) — `src/pages/bodyshopFloor/TeamLoad.tsx`, logic in
   `src/lib/bodyshopFloor/team.ts`. Built from the board rows plus the floor staff list (no extra database call).
   - Incharge tiles: cars, overdue, waiting for a team; "No incharge yet" tile.
   - One row per person and job (denter, denter helper, painter, painter helper, technician, rubbing):
     cars given (their job not done yet), working on now (with the job clock, or "with <main worker>" for
     helpers, or "on hold"), next in line, load.
   - Load words: Free now (nothing running), Busy, Full (running + `floor_load.full_waiting` or more in line,
     default 2), Overloaded (`floor_load.overloaded_cars` or more cars, default 5).
   - Filters: all / free now / overloaded, job, floor. Workers with no cars show from the staff list, only for
     the jobs their employee role names.
5. **App and job order** — the app and the classic web floor pages follow the live job order.
   - Job order is read from the database once per session (`bodyshop_floor_role_pipeline_step('RUBBING')`:
     5 = classic, 4 = v2 (fitting before rubbing, DBL-0238), 3 = v2 as first released, `v2_rubbing_first`) by
     `ensureFloorJobOrder()` (`src/lib/api/bodyshopFloorJobOrder.ts`, same file in
     `mobile/src/lib/api/`). Before DBL-0210 the classic order stays (Denter helper → Denter → Painter helper →
     Painter → Technician → Rubbing); after it, v2 (Denting with helper → Painting with helper → Fitting &
     electrical → Rubbing & polish since DBL-0238). So the app never offers a "Done" the database would refuse.
     Used by: app Bodyshop Floor Incharge, app Floor Work, web classic floor page, web Floor Work and vehicle pages.
   - Lane filter fix (web `pipelineStageFilter.ts`, prototype `mapRepairCards.ts`): the lane now comes from the
     active roles, not the step number (before, a car waiting on the painter helper showed as "Technician").
   - Wording in the app and classic web floor page: Dentor → Denter, Work Inprocess / In Process → In progress,
     "Stage saved" → "Saved", job-order messages from the live order. Stored values are unchanged.
   - My jobs today (app): waiting jobs say the job, not the role: "Start (after denting)", "Waiting for
     painting", "Starts after denting (Mahesh)".
   - Incharge quick assign (app, new screen `mobile/src/app/(tabs)/bodyshop-floor-team.tsx`, "Waiting for a
     team", module `bodyshop_floor`; a link on Bodyshop Floor Incharge once v2 is live). Cars waiting for a
     team, overdue / longest first, with the board wording and the assign clock. "Assign team" opens one sheet:
     damage size, floor incharge (defaults to the incharge using the app), denter + helper, painter + helper,
     rubbing, technician; each job can be "Not needed" with a reason. Only changes are sent, in order, through
     `bodyshop_floor_set_damage_size` / `bodyshop_floor_assign`. Incharges locked to one floor see that floor.
     Before DBL-0210 it shows a note and a link to Bodyshop Floor Incharge.
   - Tests: `mobile` vitest (`waitingTeam.test.ts`, `appSteps.test.ts`), `npm run test:bodyshop-floor` (job order).
6. **Notifications** (DBL-0211, `supabase/migrations/20261220110000_bodyshop_floor_v2_alerts.sql`, needs DBL-0210).
   Everything goes through the existing pipeline: `bodyshop_alert_log` → `bodyshop-notify` → app push
   (`bodyshop_alert_push`) + WhatsApp template `bodyshop_team_alert_v1` on the existing WhatsApp number.
   The same switches apply: Settings "Overdue alert in the app" / "on WhatsApp", and `bodyshop_notify_enabled`.
   - To the whole bodyshop team (`alert_recipients`):
     - Car waiting for a team past its limit: "Waiting for a team past 4h" (once per arrival, shop hours only).
     - Job overdue: "Overdue: painting", then "Still overdue: painting" every `alert_repeat_minutes`
       (default 4 h). Nothing while the car is on hold (when "Pause the clock while on hold" is on).
     - QC fail: "QC failed: orange peel / Back to painting." Extra damage reported, and manager exception
       used, keep the alerts DBL-0210 already queues; the sender now words them.
     - QC fail "Back to fitting" reopens fitting only. Rubbing (now after fitting, DBL-0238) is not reopened;
       the owner decided this on 2026-12-18.
   - To one worker (`employee:<CODE>`, WhatsApp from `employee_master.mobile_no`; app push only if the worker
     has a login with a push token): "Your turn: painting" when the job before theirs is done, when they are
     put on the first job, and "redo" when QC sends the job back. Trigger `zz_bodyshop_floor_your_turn`;
     saving a remark or re-saving the same people sends nothing, and installing the update sends nothing
     for cars already in progress.
   - Tapping an app alert opens the right screen: Your turn → My jobs today; Waiting for a team → Waiting for
     a team; other floor alerts → Bodyshop Floor Incharge; the rest → Repair Tracker.
   - App "Problem…" choices now use the new hold reasons: booth → Paint booth busy, colour → Colour mismatch.
   - Manager control (web): "Floor exceptions" table (cars marked floor done without all jobs, with the
     reason and who did it) for the chosen period; hidden before DBL-0211.
   - Settings (web, manager only): "Floor limits" card, limits per job in working hours (denting and
     painting per damage size) and the Team load thresholds, saved by `bodyshop_update_floor_settings`;
     hidden before DBL-0210.
   - Live: DBL-0210 and DBL-0211 applied to production 2026-12-13; `bodyshop-notify` redeployed (version 2).
     Nothing is sent while Settings "Overdue alert in the app" and WhatsApp sending are off: queued alerts
     are marked skipped. The app's tap routing needs the next app build.
   - Tests: `supabase/tests/bodyshop_steps/30_floor_alerts.test.sql` (36 checks), `scripts/bodyshop-notify.harness.ts`.
7. **Mark done on the car screen** (web, no database change). The job being worked on now (in progress,
   not on hold, someone on it) shows **Mark done**. After "Yes, done" its worker and helper are marked done
   on the assignment row, the same write the classic floor page makes, so row security decides who may.
   The job-order rule in the database still refuses it if an earlier job is open, and the floor history shows
   "Denter done" as Edited. The car then moves to the next job's column (e.g. Denting → Painting), and the
   next job's people get "Your turn". Helpers: `canMarkJobDone` / `markJobDoneUpdate` in
   `src/lib/bodyshopFloor/car.ts`, API `floorMarkJobDone` in `src/lib/api/bodyshopFloor.ts`.
8. **Admin edits at any time** (web, DBL-0267). While the repair is active an admin can change everything on the car
   screen after the floor is finished, record the QC pass on a car closed by a manager exception, and use
   "Send to next step". `bodyshop_move_step` still checks the step 5 list. Others stay locked, on the page and in the database.
9. **Admin send back** (web, DBL-0268). "Send back to a step" moves an active car to any earlier step it uses, with a
   reason. It does not reopen finished floor jobs or the QC. Cash / FOC cars need no survey approval to get a floor.
