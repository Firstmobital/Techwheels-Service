SELECT l.repair_card_id, c.job_card_no, c.do_amount, s.do_amount AS sett_do, l.component, l.amount, l.reference, l.line_type
FROM public.bodyshop_settlement_lines l
JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
WHERE l.repair_card_id IN (1603, 957)
  AND l.party = 'insurance' AND l.is_reversed = false
ORDER BY l.repair_card_id, l.component;

SELECT cs.match_key, cs.repair_card_id, c.job_card_no
FROM public.insurance_recon_claim_status cs
JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
WHERE cs.match_key = 'ICICI Lombard|MOT18182634';