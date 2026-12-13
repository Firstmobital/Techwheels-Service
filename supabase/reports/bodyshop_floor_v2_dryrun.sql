-- Bodyshop Floor v2 (DBL-0210) — dry-run report. READ ONLY.
-- Run on a database where 20261220100000_bodyshop_floor_v2.sql is applied: a local copy loaded with
-- a production snapshot (how phase 1 was checked) or a branch database. Changes nothing.
-- Set the time the board is drawn at with:  \set now '''2026-12-13 09:48+05:30'''  (default: now()).
\if :{?now}
\else
  \set now 'now()'
\endif

CREATE TEMP VIEW floor_dry AS
SELECT k.id, k.reg_number, k.current_stage, k.step, k.bodyshop_floor,
       public.bodyshop_floor_status_of(k, public.bodyshop_floor_assignment_for(k), (:now)::timestamptz) AS st
  FROM public.bodyshop_repair_cards k
 WHERE k.overall_status = 'active'
   AND (k.step = 5
        OR (k.step > 5 AND EXISTS (SELECT 1 FROM public.bodyshop_step_moves m
                                    WHERE m.repair_card_id = k.id AND m.from_step = 5 AND m.to_step > 5
                                      AND m.created_at >= public.bodyshop_floor_day_start((:now)::timestamptz))));

CREATE TEMP VIEW floor_dry_board AS
SELECT * FROM floor_dry
 WHERE NOT coalesce((st->>'floor_done')::boolean, false)
    OR coalesce((st->>'left_floor_at')::timestamptz, (:now)::timestamptz) >= public.bodyshop_floor_day_start((:now)::timestamptz);

\echo '1. Board columns (cars on the new board)'
SELECT st->>'column' AS board_column, count(*) AS cars,
       count(*) FILTER (WHERE (st->>'on_hold')::boolean) AS on_hold,
       count(*) FILTER (WHERE (st->>'waiting_extra_approval')::boolean) AS waiting_extra_approval,
       count(*) FILTER (WHERE (st->'step5'->>'status') = 'overdue') AS step5_overdue
  FROM floor_dry_board
 GROUP BY 1 ORDER BY min((st->>'current_job') IS NULL::int), 1;

\echo '2. Board column by old stage and floor'
SELECT current_stage AS old_stage, coalesce(bodyshop_floor, '(none)') AS floor, st->>'column' AS board_column, count(*)
  FROM floor_dry_board GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

\echo '3. Job statuses across all board cars'
SELECT j->>'key' AS job, j->>'status' AS status, count(*) AS cars,
       count(*) FILTER (WHERE j->>'timing' = 'overdue') AS overdue,
       count(*) FILTER (WHERE j->>'timing' = 'due_soon') AS due_soon
  FROM floor_dry_board, jsonb_array_elements(st->'jobs') j
 GROUP BY 1, 2, (j->>'n')::int ORDER BY (j->>'n')::int, 2;

\echo '4. Things to tidy up'
SELECT 'no assignment row yet' AS item, count(*) FILTER (WHERE NOT (st->>'has_assignment')::boolean) AS cars FROM floor_dry_board
UNION ALL SELECT 'no floor incharge', count(*) FILTER (WHERE st->>'incharge' IS NULL OR st->'incharge' = 'null'::jsonb) FROM floor_dry_board
UNION ALL SELECT 'damage size missing', count(*) FILTER (WHERE (st->>'damage_size_missing')::boolean) FROM floor_dry_board
UNION ALL SELECT 'job marked not needed with no reason (older entries)',
         count(DISTINCT id) FILTER (WHERE j->>'status' = 'not_needed' AND coalesce(j->>'not_needed_reason', '') = '')
    FROM floor_dry_board, jsonb_array_elements(st->'jobs') j
UNION ALL SELECT 'later job finished before an earlier one (old data)',
         count(DISTINCT b.id) FROM floor_dry_board b, jsonb_array_elements(b.st->'jobs') j1, jsonb_array_elements(b.st->'jobs') j2
   WHERE (j1->>'n')::int BETWEEN 1 AND 4 AND (j2->>'n')::int > (j1->>'n')::int AND (j2->>'n')::int <= 4
     AND j1->>'status' IN ('waiting', 'in_progress', 'on_hold') AND j2->>'status' = 'done'
UNION ALL SELECT 'floor finished earlier → leaves the board', (SELECT count(*) FROM floor_dry) - (SELECT count(*) FROM floor_dry_board);

\echo '5. Crew line totals'
SELECT sum((st->'crew'->>'workers')::int) AS workers, sum((st->'crew'->>'not_needed')::int) AS not_needed,
       sum((st->'crew'->>'to_assign')::int) AS to_assign
  FROM floor_dry_board;
