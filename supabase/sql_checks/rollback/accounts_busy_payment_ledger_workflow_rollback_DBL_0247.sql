-- Rollback DBL-0247 (ledger import workflow only — destructive to ledger import audit)

BEGIN;

DROP FUNCTION IF EXISTS public.accounts_busy_payment_list_ledger_imports(integer);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_ledger_import_apply(bigint, text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_ledger_import_preview(text, text, text, text, jsonb);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_pending_export_eligible(text, date, date, text);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_tw_line_index(text, text);

DROP TABLE IF EXISTS public.accounts_busy_payment_ledger_imports;

ALTER TABLE public.accounts_busy_payment_voucher_state
  DROP CONSTRAINT IF EXISTS accounts_busy_payment_voucher_state_import_confirmation_kind_check;
ALTER TABLE public.accounts_busy_payment_voucher_state
  ADD CONSTRAINT accounts_busy_payment_voucher_state_import_confirmation_kind_check
  CHECK (import_confirmation_kind IS NULL OR import_confirmation_kind IN ('batch', 'historical', 'admin_correction'));

COMMIT;