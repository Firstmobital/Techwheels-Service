SELECT jsonb_build_object(
  'liability_excess_main_gst_only', (
    SELECT count(*) FROM public.insurance_recon_claim_status cs
    WHERE coalesce(cs.mail_do_inr, 0) > 0.01
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND public.insurance_recon_partial_do_bridge_excess_inr(cs.match_key) > 0.05
  ),
  'cash_bridge_excess_diag', (
    SELECT count(*) FROM public.insurance_recon_claim_status cs
    WHERE coalesce(cs.mail_do_inr, 0) > 0.01
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND public.insurance_recon_cash_bridge_excess_inr(cs.match_key) > 0.05
  ),
  'dry_apply_150', public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 150, false)
) AS after_0184;