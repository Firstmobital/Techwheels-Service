-- Rollback of DBL-0326: no alerts, no pending list. The EV / PV employees themselves are not touched.
BEGIN;
SELECT cron.unschedule('ai-job-card-morning-reminder') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ai-job-card-morning-reminder');
DROP TRIGGER IF EXISTS ai_job_card_note ON public.ai_os_activity;
DROP FUNCTION IF EXISTS public.ai_job_card_check_now(bigint);
DROP FUNCTION IF EXISTS public.ai_job_card_pending();
DROP FUNCTION IF EXISTS public.ai_job_card_morning_reminder();
DROP FUNCTION IF EXISTS public.ai_job_card_open();
DROP FUNCTION IF EXISTS public.trg_ai_job_card_note();
DROP FUNCTION IF EXISTS public.ai_job_card_block(bigint, text, text, text);
DROP FUNCTION IF EXISTS public.ai_job_card_alert_users(text, text);
DROP FUNCTION IF EXISTS public.ai_job_card_push(text, uuid[], text, text);
DROP FUNCTION IF EXISTS public.ai_job_card_todo(text);
DROP TABLE IF EXISTS public.ai_job_card_blocks;
UPDATE public.ai_control_agent_registry SET access = access - 'job_card_alerts'
 WHERE id IN ('e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001');
COMMIT;
