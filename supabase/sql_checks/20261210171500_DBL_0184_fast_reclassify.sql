SELECT jsonb_build_object(
  'liability_excess_main_gst_gt_005', (
    SELECT count(*) FROM public.insurance_recon_claim_status cs
    WHERE coalesce(cs.mail_do_inr, 0) > 0.01
      AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) > cs.mail_do_inr + 0.05
  ),
  'legacy_cash_sum_excess_106', (
    SELECT count(*) FROM public.insurance_recon_claim_status cs
    WHERE coalesce(cs.mail_do_inr, 0) > 0.01
      AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) + coalesce(cs.effective_tds, 0)
        > cs.mail_do_inr + 0.01
  )
) AS fast_reclassify;