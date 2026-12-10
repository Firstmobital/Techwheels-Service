-- Cards in first gap-apply page with DO bridge excess (blocked from auto sync).
SELECT cs.repair_card_id, cs.match_key, cs.mail_do_inr,
  coalesce(cs.effective_main, 0) AS eff_main,
  coalesce(cs.effective_gst, 0) AS eff_gst,
  public.insurance_recon_partial_do_bridge_excess_inr(cs.match_key) AS bridge_excess,
  public.insurance_recon_cash_bridge_excess_inr(cs.match_key) AS cash_diag_excess
FROM public.insurance_recon_claim_status cs
INNER JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
WHERE cs.repair_card_id IS NOT NULL
  AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_tds, 0) + coalesce(cs.effective_gst, 0) > 0.01
  AND coalesce(c.overall_status, 'active') <> 'cancelled'
  AND NOT public.bodyshop_recon_card_is_cash_or_foc(cs.repair_card_id)
  AND public.insurance_recon_partial_do_bridge_excess_inr(cs.match_key) > 0.05
ORDER BY bridge_excess DESC
LIMIT 20;