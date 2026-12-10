SELECT jsonb_build_object(
  'excess_gt_do_claim_status', (
    SELECT count(*) FROM public.insurance_recon_claim_status cs
    WHERE coalesce(cs.mail_do_inr, 0) > 0.01
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) + coalesce(cs.effective_tds, 0)
        > cs.mail_do_inr + 0.01
  ),
  'dry_gap_apply', public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 400, false)
) AS dbl_0183_snapshot;