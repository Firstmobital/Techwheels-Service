-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- DBL-0289 checks — AI OS wake signal. Read-only. Every value should be true.

SELECT (SELECT count(*) = 12 FROM pg_trigger WHERE tgname IN ('ai_os_wake_insert', 'ai_os_wake_update') AND tgenabled = 'O') AS triggers_installed,
       to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL AS realtime_send_available,
       has_function_privilege('service_role', 'public.ai_os_wake_ping(text)', 'EXECUTE') AS runner_can_ping,
       NOT has_function_privilege('authenticated', 'public.ai_os_wake_ping(text)', 'EXECUTE') AS users_cannot_ping,
       NOT has_function_privilege('anon', 'public.ai_os_wake_signal(text,jsonb)', 'EXECUTE') AS anon_cannot_signal,
       NOT has_function_privilege('authenticated', 'public.ai_os_wake_signal(text,jsonb)', 'EXECUTE') AS users_cannot_signal;
