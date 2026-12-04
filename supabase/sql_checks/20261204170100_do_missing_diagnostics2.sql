-- Where is tracker DO coming from when > 0?
SELECT
  CASE
    WHEN s.do_amount IS NOT NULL AND s.do_amount > 0 THEN 'settlement_do'
    WHEN c.do_amount IS NOT NULL AND c.do_amount > 0 THEN 'card_do'
    ELSE 'none'
  END AS source,
  count(*)::int AS n
FROM public.insurance_recon_claim_status cs
JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
WHERE cs.last_event_at >= '2026-03-01T00:00:00+05:30'::timestamptz
  AND COALESCE(cs.suggested_main, 0) > 0.01
  AND public._insurance_recon_internal_do_amount(cs.repair_card_id) > 0
GROUP BY 1
ORDER BY n DESC;

-- POST_MISSING with internal DO > 0 (user may still want workflow)
SELECT count(*)::int AS post_missing_with_positive_internal_do
FROM public.insurance_recon_claim_status cs
WHERE 'POST_MISSING' = ANY (cs.exception_codes)
  AND cs.repair_card_id IS NOT NULL
  AND public._insurance_recon_internal_do_amount(cs.repair_card_id) > 0;

-- Mail DO event but internal zero (should be DO missing)
SELECT count(*)::int AS mail_do_event_internal_zero
FROM public.insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NOT NULL
  AND public._insurance_recon_effective_mail_do(cs.match_key) > 0
  AND (public._insurance_recon_internal_do_amount(cs.repair_card_id) IS NULL
    OR public._insurance_recon_internal_do_amount(cs.repair_card_id) <= 0);

-- Cards with do_amount exactly 0 on card vs null
SELECT
  sum(CASE WHEN c.do_amount IS NULL THEN 1 ELSE 0 END)::int AS card_do_null,
  sum(CASE WHEN c.do_amount = 0 THEN 1 ELSE 0 END)::int AS card_do_zero,
  sum(CASE WHEN c.do_amount > 0 THEN 1 ELSE 0 END)::int AS card_do_positive
FROM public.insurance_recon_claim_status cs
JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
WHERE cs.last_event_at >= '2026-03-01T00:00:00+05:30'::timestamptz;