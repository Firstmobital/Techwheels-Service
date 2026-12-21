-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- DBL-0246 checks — ACCOUNTS-005 BUSY payment export tracking

SELECT EXISTS (
  SELECT 1 FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'accounts_settings'
     AND column_name = 'busy_payment_regular_export_enabled'
) AS settings_regular_export_col;

SELECT EXISTS (
  SELECT 1 FROM information_schema.tables
   WHERE table_schema = 'public' AND table_name = 'accounts_busy_payment_voucher_state'
) AS voucher_state_table;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'accounts_busy_payment_export_create'
) AS export_create_fn;

SELECT public.accounts_busy_payment_cutoff() = DATE '2026-09-02' AS cutoff_date_ok;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'accounts_busy_payment_voucher_flags'
) AS voucher_flags_fn;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'accounts_busy_payment_mech_line_export_date'
) AS mech_line_export_date_fn;

SELECT EXISTS (
  SELECT 1 FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
   WHERE c.relname = 'accounts_mechanical_payment_lines'
     AND t.tgname = 'trg_accounts_busy_payment_mech_delete'
) AS mech_delete_trigger;