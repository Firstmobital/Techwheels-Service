-- BODYSHOP-INS-RECON-001 Phase 1 checks (run after DBL-0128 on dev DB)

SELECT public.normalize_insurer_for_recon('SBI General Insurance') = 'SBI General' AS sbi_alias_ok;

SELECT public.insurance_recon_build_match_key('SBI General Insurance', 'MVO4114047')
  = 'SBI General|MVO4114047' AS match_key_canonical_ok;

SELECT public.insurance_recon_infer_payment_component('payment_advisory', 1180.00, 1180.00, false)
  = 'GST_ONLY' AS gst_only_shape_ok;

SELECT public.insurance_recon_infer_payment_component('payment_advisory', 10000.00, 1800.00, false)
  = 'MAIN' AS combined_not_gst_only_ok;