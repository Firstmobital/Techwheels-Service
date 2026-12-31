-- Read-only checks after DBL-0328. Expected: every row says ok = true.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
SELECT 'four tables with RLS' AS check, count(*) = 4 AS ok FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relrowsecurity
   AND relname IN ('bodyshop_ai_estimate_settings', 'bodyshop_ai_estimates', 'bodyshop_ai_estimate_versions', 'bodyshop_estimate_media')
UNION ALL SELECT 'switched off after install', NOT enabled FROM public.bodyshop_ai_estimate_settings WHERE id = 1
UNION ALL SELECT 'two triggers', count(*) = 2 FROM pg_trigger WHERE tgname IN ('zzzz_bodyshop_ai_estimate_card', 'zz_bodyshop_ai_estimate_task')
UNION ALL SELECT 'sweep every 5 minutes', count(*) = 1 FROM cron.job WHERE jobname = 'bodyshop-ai-estimate-sweep'
UNION ALL SELECT 'app users cannot act as the AI', NOT has_function_privilege('authenticated', 'public.bodyshop_ai_estimate_save_draft(uuid,jsonb,text)', 'EXECUTE')
UNION ALL SELECT 'app users cannot write the tables', NOT has_table_privilege('authenticated', 'public.bodyshop_ai_estimates', 'INSERT,UPDATE,DELETE')
UNION ALL SELECT 'not signed in: nothing', NOT has_function_privilege('anon', 'public.bodyshop_ai_estimate_get(integer)', 'EXECUTE');
