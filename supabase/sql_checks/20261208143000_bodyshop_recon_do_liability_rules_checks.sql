-- Execution: This file can be run in one go.
-- DBL-0173 — DO liability + payment advice unity

SELECT public._insurance_recon_effective_mail_do('HDFC ERGO|C230026259660') AS jc_009311_mail_do;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'bodyshop_recon_do_liability'
) AS do_liability_fn;

SELECT EXISTS (
  SELECT 1 FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  WHERE c.relname = 'insurance_recon_events' AND t.tgname = 'trg_insurance_recon_event_schedule_sync'
) AS event_sync_trigger;