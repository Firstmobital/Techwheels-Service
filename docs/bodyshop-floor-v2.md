# Bodyshop Floor v2 — Step 5 "Repair on the floor"

Mockups: `mockup-reference/floor/` (FloorBoard, FloorCar, FloorTeam).
Database: `supabase/migrations/20261220100000_bodyshop_floor_v2.sql` (DBL-0210, **not applied**).

## Jobs and rules

| # | Job | Who | Column |
|---|-----|-----|--------|
| 0 | Assign a team | Floor incharge | Waiting for a team |
| 1 | Denting | Denter + helper (together) | Denting |
| 2 | Painting | Painter + helper | Painting |
| 3 | Rubbing & polish | Rubbing | Rubbing & polish |
| 4 | Fitting & electrical | Technician | Fitting & electrical |
| 5 | EDP (estimate update) | EDP — a tag, does not block QC | — |
| 6 | Quality check | Floor incharge | Quality check → Ready for re-inspection |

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
