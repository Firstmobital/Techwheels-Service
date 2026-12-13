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
   - Cards open the Repair Tracker car screen for now; phase 3 points them at `/bodyshop-floor/car/:id`.
   - Excel: one row per car shown, with the tracker report's floor columns (incharge, denting, painting,
     rubbing, technician, EDP, days on floor / in shop) plus current job, job status, job timing, Step 5
     status, hold reason / note, not-needed reasons, last QC, crew counts.
   - Test: `npm run test:bodyshop-floor` (no database).
