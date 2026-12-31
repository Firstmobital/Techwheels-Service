-- DBL-0393. Accounts credit (Sitapura): the login admin@firstmobital.com may also decide a credit request it raised itself.
-- Asked for by the user on 2026-12-31. Everyone else, other admins included, still cannot decide their own request.
-- The Ajmer Road desk is not changed. A decision on one's own request is marked self_decided in the audit log.
-- Rollback: supabase/sql_checks/rollback/accounts_credit_self_approve_admin_login_rollback_DBL_0393.sql

BEGIN;

ALTER TABLE public.accounts_settings ADD COLUMN IF NOT EXISTS credit_self_approve_user_ids uuid[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN public.accounts_settings.credit_self_approve_user_ids IS
  'Logins that may decide a credit request they raised themselves (DBL-0393). They still need to be an active admin.';

DO $$
DECLARE v_id uuid;
BEGIN
  SELECT u.id INTO STRICT v_id FROM public.users u WHERE lower(u.email) = 'admin@firstmobital.com' AND u.is_active;
  UPDATE public.accounts_settings SET credit_self_approve_user_ids = ARRAY[v_id];
END $$;

CREATE OR REPLACE FUNCTION public.accounts_can_self_approve_credit()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $function$
  SELECT public.is_admin() AND EXISTS (
    SELECT 1 FROM public.accounts_settings s WHERE auth.uid() = ANY (s.credit_self_approve_user_ids));
$function$;
REVOKE ALL ON FUNCTION public.accounts_can_self_approve_credit() FROM PUBLIC, anon, authenticated;

-- Only the own-request lines of the two live functions change. Stops if a line is not found exactly once.
DO $$
DECLARE
  p record; v_def text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('public.accounts_decide_credit(bigint,boolean,text)',
     'IF v_req.requested_by = auth.uid() THEN',
     'IF v_req.requested_by = auth.uid() AND NOT public.accounts_can_self_approve_credit() THEN'),
    ('public.accounts_decide_credit(bigint,boolean,text)',
     '''needs_senior'', v_req.needs_senior, ''sa_task_id'', v_task)',
     '''needs_senior'', v_req.needs_senior, ''sa_task_id'', v_task, ''self_decided'', COALESCE(v_req.requested_by = auth.uid(), false))'),
    ('public.list_accounts_credit_requests(text,integer,integer)',
     'AND r.requested_by IS DISTINCT FROM auth.uid()',
     'AND (r.requested_by IS DISTINCT FROM auth.uid() OR public.accounts_can_self_approve_credit())'),
    ('public.list_accounts_credit_requests(text,integer,integer)',
     'WHEN r.requested_by = auth.uid() THEN ''you raised this request''',
     'WHEN r.requested_by = auth.uid() AND NOT public.accounts_can_self_approve_credit() THEN ''you raised this request''')
  ) AS x(fn, old_text, new_text) LOOP
    v_def := pg_get_functiondef(p.fn::regprocedure);
    IF (length(v_def) - length(replace(v_def, p.old_text, ''))) <> length(p.old_text) THEN
      RAISE EXCEPTION 'DBL-0393: expected text not found once in %', p.fn;
    END IF;
    EXECUTE replace(v_def, p.old_text, p.new_text);
  END LOOP;
END $$;

COMMIT;
