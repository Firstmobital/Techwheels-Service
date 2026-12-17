-- =============================================================================
-- Excess refunds: only Accounts and admin (DBL_0232)
--
-- Seeing the list already needs Accounts view or admin (accounts_can_access()).
-- Approve / deny / reopen now need Accounts modify or admin (accounts_can_modify())
-- instead of the Accounts Credit Approve permission.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.accounts_excess_refund_can_decide()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.accounts_can_modify();
$$;
REVOKE ALL ON FUNCTION public.accounts_excess_refund_can_decide() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounts_excess_refund_can_decide() TO authenticated;

DO $do$
DECLARE
  v_fn regprocedure;
  v_def text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.list_accounts_excess_refunds(text, text, text, integer, integer)'::regprocedure,
    'public.accounts_decide_excess_refund(text, bigint, boolean, text)'::regprocedure,
    'public.accounts_reopen_excess_refund(bigint, text)'::regprocedure
  ] LOOP
    v_def := pg_get_functiondef(v_fn);
    v_def := replace(v_def,
      'IF NOT public.accounts_has_permission(''accounts_credit_approve'') THEN',
      'IF NOT public.accounts_excess_refund_can_decide() THEN');
    v_def := replace(v_def,
      '''permission denied: requires Accounts Credit Approve''',
      '''permission denied: only Accounts or admin can do this''');
    v_def := replace(v_def,
      '''can_decide'', public.accounts_has_permission(''accounts_credit_approve'')',
      '''can_decide'', public.accounts_excess_refund_can_decide()');
    IF v_def LIKE '%accounts_credit_approve%' THEN
      RAISE EXCEPTION 'could not rewrite %', v_fn;
    END IF;
    EXECUTE v_def;
  END LOOP;
END;
$do$;
