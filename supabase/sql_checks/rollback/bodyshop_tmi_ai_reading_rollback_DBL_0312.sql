-- Rollback of DBL-0312. First switch it off: UPDATE public.bodyshop_tmi_settings SET enabled = false WHERE id = 1;
-- Cars that are being read go to staff; then run the functions of the DBL-0311 migration again (they are CREATE OR REPLACE),
-- and deploy the edge function bodyshop-tmi-intimation from before DBL-0312.
DELETE FROM public.bodyshop_tmi_intimations WHERE trial;
UPDATE public.bodyshop_tmi_intimations SET status = 'needs_staff', problems = ARRAY['Type the details.'] WHERE status IN ('papers', 'ai_reading', 'compare', 'comparing');
ALTER TABLE public.bodyshop_tmi_intimations DROP CONSTRAINT IF EXISTS bodyshop_tmi_intimations_status_check;
ALTER TABLE public.bodyshop_tmi_intimations ADD CONSTRAINT bodyshop_tmi_intimations_status_check CHECK (status IN
  ('to_read', 'reading', 'needs_staff', 'ready', 'filing', 'filed', 'unsure', 'trial_to_read', 'trial_reading', 'trial'));
DROP FUNCTION IF EXISTS public.bodyshop_tmi_intimation_save_papers(integer, text, jsonb), public.bodyshop_tmi_intimation_papers(integer, uuid),
  public.bodyshop_tmi_intimation_save_reading(integer, uuid, jsonb);
ALTER TABLE public.bodyshop_tmi_intimations DROP COLUMN IF EXISTS trial, DROP COLUMN IF EXISTS papers, DROP COLUMN IF EXISTS readings, DROP COLUMN IF EXISTS ai_tries;
NOTIFY pgrst, 'reload schema';
