SELECT jsonb_build_object(
  'claim_status', (SELECT row_to_json(cs) FROM public.insurance_recon_claim_status cs
    WHERE cs.match_key = 'ICICI Lombard|MOT18422616' OR cs.repair_card_id = 1627 LIMIT 1),
  'effective', jsonb_build_object(
    'main', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'MAIN'),
    'gst', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'GST'),
    'tds', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'TDS')
  ),
  'settlement', (SELECT row_to_json(s) FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards rc ON rc.id = s.repair_card_id WHERE rc.id = 1627)
) AS card1627;