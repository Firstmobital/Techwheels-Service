-- Practical: golden match_key + list RPC smoke
SELECT action_code, repair_card_id, match_confidence, suggested_main, suggested_reference
FROM public.insurance_recon_claim_status
WHERE match_key = 'Bajaj General|OC271401180100004240';

SELECT public.resolve_bodyshop_card_for_recon(
  'Bajaj General',
  'OC271401180100004240',
  'RJ45CX8884',
  'IMBTAI2627009997'
) AS golden_card_id;

-- List RPC requires insurance_recon_can_view(); operator smoke via Recovery JWT session (W5).
SELECT count(*)::int AS claim_status_rows FROM public.insurance_recon_claim_status;