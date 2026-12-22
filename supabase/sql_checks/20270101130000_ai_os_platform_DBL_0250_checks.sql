-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- DBL-0250 checks — AI OS platform (AI Control Centre). Read-only. Every value should be true.

SELECT EXISTS (SELECT 1 FROM public.modules WHERE name = 'ai_control_centre' AND is_active) AS module_registered,
       (SELECT count(*) = 0 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
           AND (c.relname LIKE 'ai\_os\_%' OR c.relname LIKE 'ai\_control\_%' OR c.relname = 'web_notification_inbox')) AS rls_on_every_table,
       (SELECT count(*) = 0 FROM information_schema.role_table_grants
         WHERE table_schema = 'public' AND grantee = 'anon'
           AND (table_name LIKE 'ai\_os\_%' OR table_name LIKE 'ai\_control\_%' OR table_name = 'web_notification_inbox')) AS anon_has_no_grants,
       (SELECT NOT execution_enabled FROM public.ai_os_settings WHERE id = 1) AS execution_off_after_apply,
       (SELECT count(*) = 0 FROM public.ai_control_agent_registry) AS no_agents_after_apply,
       EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ai-os-runner-tick' AND active) AS runner_tick_scheduled,
       NOT has_function_privilege('authenticated', 'public.ai_os_runner_audit(text,text[],date,date)', 'EXECUTE') AS audit_router_server_only;
