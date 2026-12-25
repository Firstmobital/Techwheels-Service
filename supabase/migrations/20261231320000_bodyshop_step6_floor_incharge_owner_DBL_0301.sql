-- DBL-0301: the floor incharge may also move a car on from step 6 (Re-inspection).
-- Owner request 25 Dec: the floor incharge records the re-inspection from the floor and completes the work.
-- Adds FLOOR_INCHARGE to bodyshop_step_settings.owner_roles for step 6, keeping every role already there.
-- Data change on one settings row only. The step 6 items (re-inspection, parts entry, final labour) are still
-- needed before the car can move on. Rollback: supabase/sql_checks/rollback/bodyshop_step6_floor_incharge_owner_rollback_DBL_0301.sql
SET LOCAL lock_timeout = '10s';

UPDATE public.bodyshop_step_settings
   SET owner_roles = array_append(coalesce(owner_roles, '{}'::text[]), 'FLOOR_INCHARGE')
 WHERE step = 6
   AND NOT ('FLOOR_INCHARGE' = ANY (coalesce(owner_roles, '{}'::text[])));
