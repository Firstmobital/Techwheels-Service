SELECT action_code, repair_card_id, suggested_main, messages::text
FROM public.insurance_recon_claim_status
WHERE match_key = 'Bajaj General|OC271401180100004240';