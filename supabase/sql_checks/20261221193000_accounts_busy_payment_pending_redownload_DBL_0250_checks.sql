-- DBL-0250 checks — pending BUSY export re-download
-- Execution: This file can be run in one go.

SELECT EXISTS (
  SELECT 1 FROM pg_indexes
   WHERE schemaname = 'public'
     AND indexname = 'accounts_busy_payment_export_batches_idem'
     AND indexdef LIKE '%(idempotency_key)%'
     AND indexdef NOT LIKE '%created_by%'
) AS idem_index_global;

SELECT NOT EXISTS (
  SELECT pg_get_functiondef(p.oid) LIKE '%first_exported_at IS NOT NULL%'
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'accounts_busy_payment_pending_export_eligible'
) AS pending_eligible_no_export_hide;

SELECT EXISTS (
  SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'accounts_busy_payment_export_create'
     AND pg_get_functiondef(p.oid) LIKE '%WHERE idempotency_key = v_idem%'
) AS export_create_global_idem;