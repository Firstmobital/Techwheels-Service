-- Quick way back without this file: UPDATE public.ai_os_settings SET job_card_proof = 'observe' WHERE id = 1;
-- Rollback of DBL-0400: a reported job card number is saved again without the program's proof. Nothing else changes.
DO $$
DECLARE d text := pg_get_functiondef('public.ai_os_job_card_finish'::regproc);
BEGIN
  IF position(' AND NOT v_unproven' IN d) = 0 THEN RAISE EXCEPTION 'DBL-0400 is not applied'; END IF;
  EXECUTE replace(replace(replace(d, ' AND NOT v_unproven', ''), ' OR v_unproven', ''), 'IF v_unproven THEN', 'IF false THEN');
END $$;
ALTER TABLE public.ai_os_settings DROP COLUMN IF EXISTS job_card_proof;
