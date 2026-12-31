-- Rollback of DBL-0393: nobody decides their own credit request again. Decisions already made stay.
-- To only switch it off: UPDATE public.accounts_settings SET credit_self_approve_user_ids = '{}';
BEGIN;
DO $$
DECLARE v_def text;
BEGIN
  v_def := pg_get_functiondef('public.accounts_decide_credit(bigint,boolean,text)'::regprocedure);
  v_def := replace(v_def, ' AND NOT public.accounts_can_self_approve_credit()', '');
  EXECUTE replace(v_def, ', ''self_decided'', COALESCE(v_req.requested_by = auth.uid(), false)', '');
  v_def := pg_get_functiondef('public.list_accounts_credit_requests(text,integer,integer)'::regprocedure);
  v_def := replace(v_def, 'AND (r.requested_by IS DISTINCT FROM auth.uid() OR public.accounts_can_self_approve_credit())', 'AND r.requested_by IS DISTINCT FROM auth.uid()');
  EXECUTE replace(v_def, ' AND NOT public.accounts_can_self_approve_credit()', '');
END $$;
DROP FUNCTION public.accounts_can_self_approve_credit();
ALTER TABLE public.accounts_settings DROP COLUMN credit_self_approve_user_ids;
COMMIT;
