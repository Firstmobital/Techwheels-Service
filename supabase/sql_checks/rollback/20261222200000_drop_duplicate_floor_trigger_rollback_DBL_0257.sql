-- Rollback DBL-0257: nothing to run. The objects it removes were duplicates of driver_board_rules (DBL-0256).
-- To get them back, run supabase/migrations/20261222190000_floor_done_ready_for_drop_DBL_0256.sql (not recommended).
SELECT 'no rollback needed' AS note;
