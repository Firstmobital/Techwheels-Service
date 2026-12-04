-- Would do_status gate change DO missing counts?
SELECT
  count(*)::int AS advice_gt0_card_matched
FROM public.insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NOT NULL
  AND COALESCE(cs.suggested_main, 0) > 0.01
  AND cs.last_event_at >= '2026-03-01T00:00:00+05:30'::timestamptz;

SELECT
  count(*)::int AS do_not_captured_by_status
FROM public.insurance_recon_claim_status cs
JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
WHERE COALESCE(cs.suggested_main, 0) > 0.01
  AND cs.last_event_at >= '2026-03-01T00:00:00+05:30'::timestamptz
  AND (
    COALESCE(s.do_amount, c.do_amount) IS NULL
    OR COALESCE(s.do_amount, c.do_amount) <= 0
    OR lower(btrim(coalesce(s.do_status, c.do_status, ''))) NOT IN ('received', 'captured')
  );

SELECT coalesce(s.do_status, c.do_status, '(null)') AS effective_do_status, count(*)::int AS n
FROM public.insurance_recon_claim_status cs
JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
WHERE cs.repair_card_id IS NOT NULL
  AND COALESCE(cs.suggested_main, 0) > 0.01
  AND cs.last_event_at >= '2026-03-01T00:00:00+05:30'::timestamptz
GROUP BY 1
ORDER BY n DESC
LIMIT 15;