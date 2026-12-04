SELECT l.repair_card_id, l.component, sum(l.amount)::numeric(14,2) AS posted
FROM public.bodyshop_settlement_lines l
WHERE l.repair_card_id IN (1603, 957, 1101)
  AND l.party = 'insurance' AND l.is_reversed = false AND l.line_type = 'do_component'
GROUP BY l.repair_card_id, l.component
ORDER BY 1, 2;