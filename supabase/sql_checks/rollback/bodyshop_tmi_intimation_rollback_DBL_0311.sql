-- Rollback of DBL-0311. Claim numbers already written on cars stay. First switch it off:
--   UPDATE public.bodyshop_tmi_settings SET enabled = false WHERE id = 1;
-- Then put back bodyshop_claim_intimation_import_process_row from DBL-0162 and
-- insurance_recon_claim_intimation_is_placeholder from its earlier migration (both only gained the HCGTMINCLM line).
SELECT cron.unschedule('bodyshop-tmi-intimation-tick') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'bodyshop-tmi-intimation-tick');
DROP FUNCTION IF EXISTS public.bodyshop_tmi_intimation_save(integer, jsonb, boolean), public.bodyshop_tmi_intimation_get(integer),
  public.bodyshop_tmi_intimation_finish(integer, uuid, text, text, text), public.bodyshop_tmi_intimation_job(integer, uuid),
  public.bodyshop_tmi_intimation_save_read(integer, text, jsonb, text[], text[]), public.bodyshop_tmi_intimation_take(),
  public.bodyshop_tmi_intimation_tick(), public.bodyshop_tmi_claim_doc(integer), public.bodyshop_tmi_is_due(public.bodyshop_repair_cards),
  public.bodyshop_tmi_branch(text), public.bodyshop_tmi_problems(jsonb, date);
DROP TABLE IF EXISTS public.bodyshop_tmi_intimations, public.bodyshop_tmi_settings;
NOTIFY pgrst, 'reload schema';
