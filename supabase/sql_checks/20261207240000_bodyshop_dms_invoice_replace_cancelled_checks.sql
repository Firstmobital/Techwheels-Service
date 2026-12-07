-- DBL-0167 read-only checks
SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'bodyshop_dms_invoice_is_cancelled_only'
) AS has_cancelled_only_fn;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'reconcile_bodyshop_invoice_from_dms_for_card'
) AS has_card_reconcile_rpc;

SELECT pg_get_functiondef(p.oid) LIKE '%replaced%'
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'reconcile_bodyshop_invoice_from_dms';