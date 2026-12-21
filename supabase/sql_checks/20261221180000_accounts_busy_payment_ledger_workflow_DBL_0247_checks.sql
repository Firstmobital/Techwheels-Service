-- DBL-0247 checks — BUSY ledger workflow

SELECT EXISTS (
  SELECT 1 FROM information_schema.tables
   WHERE table_schema = 'public' AND table_name = 'accounts_busy_payment_ledger_imports'
) AS ledger_imports_table;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'accounts_busy_payment_ledger_import_preview'
) AS ledger_preview_fn;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'accounts_busy_payment_pending_export_eligible'
) AS pending_export_fn;

SELECT EXISTS (
  SELECT 1 FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
   WHERE t.relname = 'accounts_busy_payment_voucher_state'
     AND c.conname = 'accounts_busy_payment_voucher_state_import_confirmation_kind_check'
     AND pg_get_constraintdef(c.oid) LIKE '%ledger%'
) AS confirmation_kind_ledger;