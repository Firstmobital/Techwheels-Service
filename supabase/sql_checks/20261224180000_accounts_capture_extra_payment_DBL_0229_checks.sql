-- DBL-0229: Accounts capture accepts extra payment from any capturing user (with a reason) — read-only checks.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every column must be true.
-- Rollback: supabase/sql_checks/rollback/accounts_capture_extra_payment_rollback_DBL_0229.sql

SELECT
  position('accounts_override' IN p.prosrc) = 0 AS no_override_permission_check,
  position('an override reason is required' IN p.prosrc) > 0 AS reason_still_required,
  position('accounts_require_modify()' IN p.prosrc) > 0 AS modify_still_required,
  position('capture_override' IN p.prosrc) > 0 AS override_audit_kept,
  p.prosecdef AS security_definer,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_execute
FROM pg_proc p
WHERE p.oid = 'public.accounts_capture_payment(bigint,jsonb,text)'::regprocedure;
