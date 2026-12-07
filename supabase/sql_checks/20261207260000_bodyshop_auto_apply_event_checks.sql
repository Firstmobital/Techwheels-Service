SELECT EXISTS (
  SELECT 1 FROM information_schema.tables
  WHERE table_schema = 'public' AND table_name = 'bodyshop_auto_apply_event'
) AS auto_apply_table_exists;

SELECT apply_category, count(*)::int AS cards, round(coalesce(sum(amount_inr), 0), 2) AS amount_inr
FROM public.bodyshop_auto_apply_event
GROUP BY 1
ORDER BY 1;