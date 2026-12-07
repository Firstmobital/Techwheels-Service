-- Read-only checks for DBL-0166
SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'bodyshop_latest_live_dms_invoice'
) AS has_latest_live_fn;

SELECT EXISTS (
  SELECT 1 FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  WHERE c.relname = 'bodyshop_repair_cards'
    AND t.tgname = 'trg_reconcile_bodyshop_invoice_on_repair_card_jc'
    AND NOT t.tgisinternal
) AS has_repair_card_trigger;

SELECT pg_get_functiondef(p.oid) LIKE '%bodyshop_latest_live_dms_invoice%'
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'reconcile_bodyshop_invoice_from_dms';