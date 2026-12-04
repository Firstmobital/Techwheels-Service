SELECT
  coalesce(s.do_status, c.do_status, '(null)') AS do_status,
  CASE
    WHEN coalesce(s.do_amount, c.do_amount) IS NULL THEN 'null'
    WHEN coalesce(s.do_amount, c.do_amount) <= 0 THEN 'zero'
    ELSE 'positive'
  END AS do_amt_bucket,
  count(*)::int AS n
FROM public.insurance_recon_claim_status cs
JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
WHERE 'POST_MISSING' = ANY (cs.exception_codes)
GROUP BY 1, 2
ORDER BY n DESC;