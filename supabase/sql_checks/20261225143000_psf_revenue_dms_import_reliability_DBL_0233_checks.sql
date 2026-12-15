-- DBL-0233 checks (read-only assertions after apply)

SELECT EXISTS (
  SELECT 1 FROM pg_tables
  WHERE schemaname = 'public' AND tablename = 'psf_revenue_dms_downstream_queue'
) AS queue_table_exists;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'psf_revenue_dms_drain_downstream_queue'
) AS drain_fn_exists;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'run_psf_revenue_dms_import_batch'
    AND pg_get_functiondef(p.oid) LIKE '%DISABLE TRIGGER trg_sync_bodyshop_invoice_account_ins%'
    AND pg_get_functiondef(p.oid) LIKE '%psf_revenue_dms_enqueue_downstream_queue%'
) AS import_batch_defers_downstream;