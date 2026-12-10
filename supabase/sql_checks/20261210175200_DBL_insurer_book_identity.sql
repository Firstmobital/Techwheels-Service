-- Per-card insurer book: do_released + insurance_due ≈ do_amount (active cards with DO).

SELECT jsonb_build_object(
  'cards_with_do', count(*)::int,
  'within_1_rupee', count(*) FILTER (WHERE abs(delta) <= 1)::int,
  'outside_1_rupee', count(*) FILTER (WHERE abs(delta) > 1)::int,
  'sum_positive_delta', round(sum(delta) FILTER (WHERE delta > 1), 2),
  'worst_10', (
    SELECT coalesce(jsonb_agg(row_to_json(w)::jsonb), '[]'::jsonb)
    FROM (
      SELECT s.repair_card_id, s.job_card_no,
        s.do_amount, s.do_released_amount, s.insurance_due_amount,
        round(coalesce(s.do_released_amount,0)+coalesce(s.insurance_due_amount,0)-coalesce(s.do_amount,0), 2) AS delta
      FROM public.bodyshop_settlements s
      JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
      WHERE coalesce(c.overall_status, 'active') <> 'cancelled' AND coalesce(s.do_amount, 0) > 0.01
      ORDER BY abs(coalesce(s.do_released_amount,0)+coalesce(s.insurance_due_amount,0)-coalesce(s.do_amount,0)) DESC
      LIMIT 10
    ) w
  )
) AS book_identity
FROM (
  SELECT round(coalesce(s.do_released_amount,0)+coalesce(s.insurance_due_amount,0)-coalesce(s.do_amount,0), 2) AS delta
  FROM public.bodyshop_settlements s
  JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
  WHERE coalesce(c.overall_status, 'active') <> 'cancelled' AND coalesce(s.do_amount, 0) > 0.01
) x;