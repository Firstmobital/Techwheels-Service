-- Rollback DBL-0246 (destructive — drops BUSY payment export tracking only)

BEGIN;

DROP TRIGGER IF EXISTS trg_accounts_busy_payment_mech_void ON public.accounts_mechanical_payment_lines;
DROP TRIGGER IF EXISTS trg_accounts_busy_payment_mech_delete ON public.accounts_mechanical_payment_lines;
DROP TRIGGER IF EXISTS trg_accounts_busy_payment_bs_reversed ON public.bodyshop_settlement_lines;
DROP FUNCTION IF EXISTS public.accounts_busy_payment_trg_mech_void();
DROP FUNCTION IF EXISTS public.accounts_busy_payment_trg_mech_delete();
DROP FUNCTION IF EXISTS public.accounts_busy_payment_trg_bs_reversed();

DROP FUNCTION IF EXISTS public.accounts_busy_payment_undo_import_confirmation(text, bigint, text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_confirm_import(bigint, jsonb);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_list_batches(text, text, date, date, text, integer);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_get_batch(bigint);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_export_create(text, text, date, date, text, text, jsonb, text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_validate_line(text, bigint, text, date, date, text, text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_reconciliation_apply(jsonb, text, text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_reconciliation_list(text, text, date, date, text, text, text, integer, integer);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_reconciliation_summary(text, text, date, date, text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_voucher_flags(text, text, date, date, text, integer, integer);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_count_unreviewed_eligible(text, text, text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_admin_set_regular_export(boolean);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_admin_complete_historical_reconciliation();
DROP FUNCTION IF EXISTS public.accounts_busy_payment_dashboard(text, text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_dms_invoice_date_for_jc(text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_mech_line_export_date(bigint, date, date);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_workflow_status();
DROP FUNCTION IF EXISTS public.accounts_busy_payment_is_imported(text, timestamptz);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_mech_export_date(date, date);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_require_admin();
DROP FUNCTION IF EXISTS public.accounts_busy_payment_require_modify();
DROP FUNCTION IF EXISTS public.accounts_busy_payment_require_view();
DROP FUNCTION IF EXISTS public.accounts_busy_payment_cutoff();

DROP TABLE IF EXISTS public.accounts_busy_payment_export_batch_lines;
DROP TABLE IF EXISTS public.accounts_busy_payment_export_batches;
DROP TABLE IF EXISTS public.accounts_busy_payment_voucher_state;

ALTER TABLE public.accounts_settings
  DROP COLUMN IF EXISTS busy_payment_historical_reconciliation_completed_at,
  DROP COLUMN IF EXISTS busy_payment_regular_export_enabled;

COMMIT;