-- Run on local DB after DBL-0120–0123 with golden fixtures loaded.
-- MOT18182634: GST-only must not inflate MAIN under v3.
SELECT public.insurance_recon_matcher_version() AS matcher_version;

SELECT 'MOT18182634' AS case_id,
       public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18182634', 'MAIN') AS eff_main,
       public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18182634', 'GST') AS eff_gst;

-- Enable v3 locally only:
-- UPDATE public.insurance_recon_settings SET value = 'v3' WHERE key = 'matcher_version';
-- SELECT suggested_main, effective_main, suggested_gst, effective_gst
-- FROM public.insurance_recon_claim_status WHERE match_key = 'ICICI Lombard|MOT18182634';