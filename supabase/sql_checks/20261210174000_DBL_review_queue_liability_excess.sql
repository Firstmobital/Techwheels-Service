SELECT cs.match_key, cs.repair_card_id, cs.mail_do_inr,
  round(coalesce(cs.effective_main, 0), 2) AS eff_main,
  round(coalesce(cs.effective_gst, 0), 2) AS eff_gst,
  round(coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) - cs.mail_do_inr, 2) AS bridge_excess
FROM public.insurance_recon_claim_status cs
WHERE coalesce(cs.mail_do_inr, 0) > 0.01
  AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
  AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) > cs.mail_do_inr + 0.05
ORDER BY bridge_excess DESC;