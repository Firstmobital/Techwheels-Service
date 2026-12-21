-- DBL-0245 reapply: accounts_mechanical_recalc auto-close sets decided_at — read-only checks.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every column must be true.
-- Rollback: supabase/sql_checks/rollback/accounts_credit_auto_close_decided_at_rollback_DBL_0245.sql

SELECT
  position('decided_at = COALESCE(decided_at, clock_timestamp())' IN p.prosrc) > 0 AS recalc_sets_decided_at_on_auto_close,
  position('paid in full before a decision' IN p.prosrc) > 0 AS closed_reason_unchanged,
  p.prosecdef AS security_definer,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') = false AS recalc_not_executable_by_app
FROM pg_proc p
WHERE p.oid = 'public.accounts_mechanical_recalc(bigint)'::regprocedure;