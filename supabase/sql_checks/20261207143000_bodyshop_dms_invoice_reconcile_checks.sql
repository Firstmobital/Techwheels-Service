-- Read-only checks for 20261207143000_bodyshop_dms_invoice_reconcile.sql (DBL-0159)

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'bodyshop_settlement_financial_lock'
) AS financial_lock_fn_exists;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'reconcile_bodyshop_invoice_from_dms'
) AS reconcile_fn_exists;

SELECT pg_get_functiondef(p.oid) LIKE '%reconcile_bodyshop_invoice_from_dms(v_jcs)%'
  AS dms_trigger_should_call_reconcile
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'trg_sync_bodyshop_invoice_account_from_dms';