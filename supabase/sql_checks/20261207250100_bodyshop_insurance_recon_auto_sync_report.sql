-- Post DBL-0169 deployment: eligibility / skip / flag breakdown (non-cash, recon-linked cards).

WITH scope AS (
  SELECT DISTINCT cs.repair_card_id AS id
  FROM public.insurance_recon_claim_status cs
  INNER JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
  WHERE cs.repair_card_id IS NOT NULL
    AND coalesce(c.overall_status, 'active') <> 'cancelled'
    AND lower(btrim(coalesce(c.customer_type, ''))) NOT IN ('cash', 'foc')
),
keys AS (
  SELECT s.id AS repair_card_id,
         count(DISTINCT cs.match_key)::int AS match_key_count,
         max(cs.match_confidence)::smallint AS max_confidence
  FROM scope s
  LEFT JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = s.id
  GROUP BY s.id
),
auto_tokens AS (
  SELECT l.repair_card_id,
         count(*)::int AS auto_lines,
         sum(l.amount) FILTER (WHERE l.component = 'MAIN') AS auto_main,
         sum(l.amount) FILTER (WHERE l.component = 'GST') AS auto_gst,
         sum(l.amount) FILTER (WHERE l.component = 'TDS') AS auto_tds
  FROM public.bodyshop_settlement_lines l
  WHERE l.import_row_token LIKE 'ins-recon-auto:%'
    AND NOT l.is_reversed
    AND l.line_type <> 'reversal'
  GROUP BY l.repair_card_id
)
SELECT
  (SELECT count(*) FROM scope) AS cards_in_scope,
  count(*) FILTER (WHERE k.match_key_count > 1) AS flagged_multi_match_key,
  count(*) FILTER (WHERE k.match_key_count = 1 AND k.max_confidence < 90) AS skipped_low_confidence,
  count(*) FILTER (WHERE k.match_key_count = 1 AND k.max_confidence >= 90) AS unique_high_confidence,
  (SELECT count(DISTINCT repair_card_id) FROM auto_tokens) AS cards_with_auto_lines,
  coalesce((SELECT sum(auto_main) FROM auto_tokens), 0) AS auto_main_posted_inr,
  coalesce((SELECT sum(auto_gst) FROM auto_tokens), 0) AS auto_gst_posted_inr,
  coalesce((SELECT sum(auto_tds) FROM auto_tokens), 0) AS auto_tds_posted_inr
FROM keys k;

-- Cards auto-captured DO in live run (actor email stamp)
SELECT c.id, c.job_card_no, c.claim_intimation_no, s.do_amount, s.do_status, s.updated_by
FROM public.bodyshop_settlements s
JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
WHERE s.updated_by = 'insurance-recon-auto@system'
  AND s.do_amount IS NOT NULL
ORDER BY s.updated_at DESC
LIMIT 20;