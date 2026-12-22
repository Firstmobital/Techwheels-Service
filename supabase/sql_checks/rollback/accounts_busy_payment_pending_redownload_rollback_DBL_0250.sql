-- Rollback DBL-0250: restore per-user idempotency index and re-apply DBL-0247 pending_export_eligible from repo migration file.
DROP INDEX IF EXISTS public.accounts_busy_payment_export_batches_idem;
CREATE UNIQUE INDEX accounts_busy_payment_export_batches_idem
  ON public.accounts_busy_payment_export_batches (created_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
-- Re-run bodies from 20261221180000_accounts_busy_payment_ledger_workflow_DBL_0247.sql and
-- accounts_busy_payment_export_create from 20261231120000_accounts_busy_payment_export_DBL_0246.sql manually.