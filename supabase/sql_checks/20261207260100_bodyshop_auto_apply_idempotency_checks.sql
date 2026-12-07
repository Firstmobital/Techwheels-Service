-- DBL-0170 practical verification (run on production; use BEGIN/ROLLBACK for mutating probes).

SELECT apply_category, count(*)::int AS cards
FROM public.bodyshop_auto_apply_event
GROUP BY 1
ORDER BY 1;

-- Idempotent log (expect row count unchanged; amount unchanged on card 620 if present)
BEGIN;
SELECT count(*)::int AS n0 FROM public.bodyshop_auto_apply_event;
SELECT public.log_bodyshop_auto_apply_success(620, 'do', 99999, 'idempotency_test', 'must_not_duplicate');
SELECT count(*)::int AS n1 FROM public.bodyshop_auto_apply_event;
SELECT amount_inr FROM public.bodyshop_auto_apply_event WHERE repair_card_id = 620 AND apply_category = 'do';
ROLLBACK;