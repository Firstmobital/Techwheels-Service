-- DBL-0243 paired checks (read-only): IRA discount auto-approve. Execution: run in one go; expect every flag true.
SELECT jsonb_build_object(
  'setting_column', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ira_settings' AND column_name = 'discount_auto_approve_pct'),
  'setting_default_10', (SELECT discount_auto_approve_pct = 10 FROM public.ira_settings WHERE id = 1),
  'request_has_rule', pg_get_functiondef('public.ira_request_discount(bigint,numeric,text,text)'::regprocedure) LIKE '%discount_auto_approve_pct%',
  'request_not_anon', NOT has_function_privilege('anon', 'public.ira_request_discount(bigint,numeric,text,text)', 'EXECUTE'),
  'request_authenticated', has_function_privilege('authenticated', 'public.ira_request_discount(bigint,numeric,text,text)', 'EXECUTE')
) AS checks;
