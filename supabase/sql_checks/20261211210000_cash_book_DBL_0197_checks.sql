-- DBL-0197 / 0197b / 0197c / 0197d: Cash Book module — read-only post-apply verification.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every query returns boolean columns that must all be true (sections C and D only after the operational steps they name).
-- Behavioural tests (RPCs + triggers, rolled back): supabase/sql_checks/regression/cash_book_assertions_DBL_0197.sql
-- Rollback: supabase/sql_checks/rollback/cash_book_rollback_DBL_0197.sql

-- A. Structure ------------------------------------------------------------------
SELECT
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND c.relname IN ('cash_book_branches', 'cash_book_heads', 'cash_receipt_sources', 'cash_book_voucher_series',
                        'cash_book_import_batches', 'cash_book_entries', 'cash_book_advance_allocations')) = 7 AS tables_ok,
  (SELECT bool_and(c.relrowsecurity) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname LIKE 'cash\_book\_%' AND c.relkind = 'r') AS rls_enabled_ok,
  to_regclass('public.cash_book_balance') IS NOT NULL AS balance_view_ok,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'payroll_advance_schedules' AND column_name LIKE 'cash\_book\_%') = 4 AS schedule_columns_ok;

SELECT
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_cash_book_mechanical_line' AND NOT tgisinternal) AS mech_trigger_ok,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_cash_book_bodyshop_line' AND NOT tgisinternal) AS bodyshop_trigger_ok,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_cash_book_entries_guard' AND NOT tgisinternal) AS append_only_guard_ok,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_cash_book_entries_no_truncate' AND NOT tgisinternal) AS truncate_guard_ok,
  EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'cash_book_entries_source_live_uniq') AS idempotency_index_ok;

-- Writes only through RPCs: no INSERT/UPDATE/DELETE grant to app roles; RPCs not callable by anon.
SELECT
  NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
               WHERE table_schema = 'public' AND table_name LIKE 'cash\_book\_%'
                 AND grantee IN ('anon', 'authenticated') AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')) AS no_direct_writes_ok,
  NOT has_function_privilege('anon', 'public.cash_book_post_payment(text,bigint,text,text,numeric,boolean,text,text)', 'EXECUTE') AS anon_no_rpc_ok,
  has_function_privilege('authenticated', 'public.cash_book_post_payment(text,bigint,text,text,numeric,boolean,text,text)', 'EXECUTE') AS auth_rpc_ok,
  NOT has_function_privilege('authenticated', 'public.cash_book_internal_mark_reversed(bigint)', 'EXECUTE') AS internal_helpers_hidden_ok,
  NOT has_function_privilege('authenticated', 'public.payroll_advance_recompute(bigint)', 'EXECUTE') AS recompute_hidden_ok;

SELECT
  position('payroll_advance_recompute' IN pg_get_functiondef('public.payroll_finalize_month(date,text)'::regprocedure)) > 0 AS finalize_patched_ok,
  position('cash_book_entry_id IS NULL' IN pg_get_functiondef('public.payroll_unlock_month(date,text,text,text)'::regprocedure)) > 0 AS unlock_patched_ok;

-- B. Seeds ----------------------------------------------------------------------
SELECT
  EXISTS (SELECT 1 FROM public.modules WHERE name = 'cash_book' AND route = '/cash-book' AND is_active) AS module_ok,
  EXISTS (SELECT 1 FROM public.cash_book_branches WHERE branch = 'Sitapura' AND branch_key = 'SITAPURA'
           AND opening_balance = 216067 AND opening_date = DATE '2026-11-01' AND auto_post_from = DATE '2026-12-01'
           AND holding_limit = 150000 AND default_bank_account = 'STATE BANK OF INDIA-760445') AS sitapura_branch_ok,
  (SELECT count(*) FROM public.cash_book_voucher_series WHERE branch = 'Sitapura') = 3 AS sitapura_series_ok,
  (SELECT count(*) FROM public.cash_book_heads WHERE kind = 'salary') = 1 AS one_salary_head_ok,
  (SELECT count(*) FROM public.cash_book_heads WHERE is_vehicle_related) >= 5 AS vehicle_heads_ok,
  (SELECT count(*) FROM public.cash_receipt_sources WHERE needs_staff) = 1 AS one_staff_source_ok;

-- C. After the November Tally import (Settings → Tally import, expected closing 66435) ---------------
SELECT
  public.cash_book_cash_in_hand('Sitapura', DATE '2026-11-30') = 66435 AS nov_closing_matches_tally,
  NOT EXISTS (SELECT 1 FROM public.cash_book_entries WHERE branch = 'Sitapura' AND entry_kind = 'import'
               AND entry_date >= DATE '2026-12-01') AS import_before_cutover_ok;

-- D. After the auto-receipt backfill from 2026-12-01 (Settings → Auto receipts backfill) ---------------
-- Sanity window verified on live data before apply: 1–11 Dec = 102 receipts, ₹7,35,789.
SELECT
  count(*) = 102 AS dec_1_11_count_ok,
  COALESCE(sum(cash_in), 0) = 735789 AS dec_1_11_amount_ok
FROM public.cash_book_entries
WHERE branch = 'Sitapura' AND entry_kind = 'auto' AND status = 'posted' AND reverses_entry_id IS NULL
  AND entry_date BETWEEN DATE '2026-12-01' AND DATE '2026-12-11';

-- Every live cash line in Accounts (Sitapura, since cut-over) has exactly one live cash book receipt.
SELECT NOT EXISTS (
  SELECT 1
    FROM public.accounts_mechanical_payment_lines l
    JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
   WHERE l.payment_mode = 'cash'
     AND l.payment_received_date >= DATE '2026-12-01'
     AND public.cash_book_branch_for(COALESCE(NULLIF(btrim(e.branch), ''), e.location)) = 'Sitapura'
     AND NOT EXISTS (SELECT 1 FROM public.cash_book_entries x
                      WHERE x.source_table = 'accounts_mechanical_payment_lines' AND x.source_id = l.id
                        AND x.status = 'posted' AND x.reverses_entry_id IS NULL)
) AS mechanical_cash_all_posted;

-- Balance identity: opening + Σin − Σout = cash in hand.
SELECT b.branch,
       b.opening_balance + COALESCE(sum(e.cash_in - e.cash_out), 0) = public.cash_book_cash_in_hand(b.branch) AS balance_identity_ok,
       public.cash_book_cash_in_hand(b.branch) >= 0 AS never_negative_now
  FROM public.cash_book_branches b
  LEFT JOIN public.cash_book_entries e ON e.branch = b.branch AND e.entry_date >= b.opening_date
 GROUP BY b.branch, b.opening_balance;
