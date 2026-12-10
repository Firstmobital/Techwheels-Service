SELECT public.sync_bodyshop_insurance_recon_partial_safe_live_backfill(true) AS dbl_0182_dry_run;

SELECT jsonb_build_object(
  'main_eff', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'MAIN'),
  'tds_eff', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'TDS'),
  'do_bridge_excess', public.insurance_recon_partial_do_bridge_excess_inr('ICICI Lombard|MOT18422616'),
  'mail_do', 12052,
  'tranche_sum', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'MAIN')
    + public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'TDS'),
  'deferred_gst_liability', 1838.46,
  'sync_dry', public.sync_bodyshop_insurance_recon_for_card(1627, true, false),
  'settlement', (
    SELECT row_to_json(s)::jsonb FROM public.bodyshop_settlements s WHERE s.repair_card_id = 1627 ORDER BY id DESC LIMIT 1
  ),
  'posted', (
    SELECT jsonb_object_agg(component, amount)
    FROM public.bodyshop_settlement_lines l
    JOIN public.bodyshop_settlements s ON s.id = l.settlement_id
    WHERE s.repair_card_id = 1627 AND l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
  )
) AS card_1627_after_0182;