-- Rollback of DBL-0391: stops the daily round-off. Entries already made stay; each can be reversed on the file
-- (insurer: settlement line of small-due-auto@system, customer: discount entered by "Automatic round-off").
BEGIN;
SELECT cron.unschedule('bodyshop-small-due-round-off');
DROP PROCEDURE IF EXISTS public.bodyshop_small_due_round_off(integer);
DROP FUNCTION IF EXISTS public._bodyshop_round_off_small_due(integer, numeric);
DROP FUNCTION IF EXISTS public._bodyshop_small_due_files(integer, numeric);
DELETE FROM public.insurance_recon_settings WHERE key IN ('bodyshop_small_due_round_off', 'bodyshop_small_due_round_off_last');
COMMIT;
