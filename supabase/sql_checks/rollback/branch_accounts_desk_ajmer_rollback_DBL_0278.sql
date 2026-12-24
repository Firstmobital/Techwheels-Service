-- Rollback DBL-0278 (Ajmer Road Accounts Desk). Refuses once money has been captured: receipts and cash book entries are records.
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.branch_desk_receipts) THEN
    RAISE EXCEPTION 'branch_desk_receipts has rows: hide the desk (modules.is_active = false) instead of rolling back';
  END IF;
END $$;
DROP TRIGGER IF EXISTS trg_cash_book_branches_one_receipt_source ON public.cash_book_branches;
ALTER TABLE public.cash_book_entries DROP CONSTRAINT cash_book_entries_source_table_check;
ALTER TABLE public.cash_book_entries ADD CONSTRAINT cash_book_entries_source_table_check CHECK (
  source_table IS NULL OR source_table IN ('accounts_mechanical_payment_lines', 'bodyshop_settlement_lines', 'cash_book_dms_captures'));
-- Then restore the two Payment Inbox functions from supabase/backups/full_metadata.sql (state before DBL-0278):
--   public._payment_inbox_payment_rows(), public._payment_inbox_target_json(text, bigint)
-- They must be restored BEFORE the tables below are dropped, or the Payment Inbox stops working.
DO $$ BEGIN
  IF position('branch_desk' in pg_get_functiondef('public._payment_inbox_payment_rows()'::regprocedure)) > 0
     OR position('branch_desk' in pg_get_functiondef('public._payment_inbox_target_json(text,bigint)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'restore _payment_inbox_payment_rows and _payment_inbox_target_json first (see the note above)';
  END IF;
END $$;
DROP TABLE public.branch_desk_receipts, public.branch_desk_bills, public.branch_desk_counters;
DO $$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
            AND (p.proname ~ '^_?branch_desk_' OR p.proname IN ('cash_book_sync_branch_desk', 'trg_branch_desk_receipts_cash_book', 'cash_book_branches_one_receipt_source')) LOOP
    EXECUTE format('DROP FUNCTION %s', f);
  END LOOP;
END $$;
DROP TABLE public.branch_desks;
DROP INDEX public.payment_inbox_payments_source_ref_key_idx, public.payment_inbox_payments_reference_key_idx,
  public.payment_inbox_payments_auth_code_key_idx, public.payment_inbox_payments_rrn_end_idx;
DELETE FROM public.modules WHERE name = 'accounts_ajmer_road';
COMMIT;
