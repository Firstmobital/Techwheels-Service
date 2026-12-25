-- Rollback for DBL-0301: take FLOOR_INCHARGE back out of the step 6 owners (other roles unchanged).
SET LOCAL lock_timeout = '10s';
UPDATE public.bodyshop_step_settings
   SET owner_roles = array_remove(owner_roles, 'FLOOR_INCHARGE')
 WHERE step = 6;
