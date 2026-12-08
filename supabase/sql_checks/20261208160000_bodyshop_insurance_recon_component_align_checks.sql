-- Execution: This file can be run in one go.
-- DBL-0174 — scoped component alignment

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'bodyshop_recon_scoped_advice_target'
) AS scoped_target_fn;

-- GST-only advice must not coerce MAIN target to zero (ICICI MOT18083661 / card 903).
SELECT public.bodyshop_recon_scoped_advice_target('ICICI Lombard|MOT18083661', 'MAIN') AS card903_main_tgt,
       public.bodyshop_recon_scoped_advice_target('ICICI Lombard|MOT18083661', 'GST') AS card903_gst_tgt;

-- JC 009311: DO mail amount is liability, not MAIN payment advice target.
SELECT public.bodyshop_recon_scoped_advice_target('HDFC ERGO|C230026259660', 'MAIN') AS jc_009311_main_tgt,
       public._insurance_recon_effective_mail_do('HDFC ERGO|C230026259660') AS jc_009311_mail_do;