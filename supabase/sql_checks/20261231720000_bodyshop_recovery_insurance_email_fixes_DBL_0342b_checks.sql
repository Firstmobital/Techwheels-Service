-- Execution: This file can be run in one go.
-- DBL-0342b checks (run after 20261231720000_bodyshop_recovery_insurance_email_fixes_DBL_0342b.sql).

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'bodyshop_recovery_email_may_send'
) AS has_may_send;

SELECT pg_get_functiondef(p.oid) LIKE '%has_module_modify(''bodyshop_recovery'')%'
   AND pg_get_functiondef(p.oid) NOT LIKE '%has_module_view(''bodyshop_recovery'')%'
  AS send_fn_excludes_view_only
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname = 'bodyshop_recovery_email_may_send';

SELECT pg_get_functiondef(p.oid) LIKE '%insurer_mail_readings%'
   AND pg_get_functiondef(p.oid) LIKE '%gmail_messages%'
   AND pg_get_functiondef(p.oid) NOT LIKE '%to_addr%'
  AS suggest_uses_live_gmail_schema
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname = 'bodyshop_recovery_email_suggest_recipients';