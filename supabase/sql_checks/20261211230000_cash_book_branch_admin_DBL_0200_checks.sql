-- DBL-0200: Cash Book add / remove branch with starting voucher series — read-only post-apply verification.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every query returns boolean columns that must all be true.
-- Behavioural tests (rolled back): supabase/sql_checks/regression/cash_book_branch_admin_assertions_DBL_0200.sql
-- Rollback: supabase/sql_checks/rollback/cash_book_branch_admin_rollback_DBL_0200.sql

-- A. Functions and grants -----------------------------------------------------
SELECT
  to_regprocedure('public.cash_book_create_branch(text,numeric,date,date,numeric,text,jsonb)') IS NOT NULL AS create_branch_ok,
  to_regprocedure('public.cash_book_delete_branch(text,text)') IS NOT NULL AS delete_branch_ok,
  (SELECT bool_and(p.prosecdef) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('cash_book_create_branch', 'cash_book_delete_branch', 'cash_book_context')) AS security_definer_ok,
  has_function_privilege('authenticated', 'public.cash_book_create_branch(text,numeric,date,date,numeric,text,jsonb)', 'EXECUTE') AS create_grant_ok,
  has_function_privilege('authenticated', 'public.cash_book_delete_branch(text,text)', 'EXECUTE') AS delete_grant_ok,
  NOT has_function_privilege('anon', 'public.cash_book_create_branch(text,numeric,date,date,numeric,text,jsonb)', 'EXECUTE') AS create_anon_blocked_ok,
  NOT has_function_privilege('anon', 'public.cash_book_delete_branch(text,text)', 'EXECUTE') AS delete_anon_blocked_ok;

-- B. cash_book_context exposes entry_count per branch --------------------------
SELECT
  position('entry_count' IN pg_get_functiondef('public.cash_book_context()'::regprocedure)) > 0 AS context_entry_count_ok;

-- C. Existing data untouched ------------------------------------------------------
SELECT
  (SELECT count(*) FROM public.cash_book_voucher_series s
    WHERE NOT EXISTS (SELECT 1 FROM public.cash_book_branches b WHERE b.branch = s.branch)) = 0 AS no_orphan_series_ok,
  (SELECT bool_and(c = 3) FROM (SELECT count(*) AS c FROM public.cash_book_voucher_series GROUP BY branch) x) AS three_series_per_branch_ok,
  (SELECT count(*) = count(DISTINCT prefix) FROM public.cash_book_voucher_series) AS prefixes_unique_ok;
