-- Rollback of DBL-0310. The employee is archived, not deleted, so its task history stays.
-- The saved login "tata-ev-dms-workshop" is removed under AI OS -> Browser & Credentials.
BEGIN;
DROP TRIGGER IF EXISTS zz_ai_os_ev_job_card ON public.service_reception_entries;
DROP TRIGGER IF EXISTS ai_os_ev_job_card_done ON public.ai_os_tasks;
DROP FUNCTION IF EXISTS public.trg_ai_os_ev_job_card_reception();
DROP FUNCTION IF EXISTS public.trg_ai_os_ev_job_card_done();
DROP FUNCTION IF EXISTS public.ai_os_ev_job_card_queue(bigint, timestamptz);
UPDATE public.ai_control_agent_registry SET archived = true WHERE id = 'e7a0c0de-0310-4000-a000-000000000001';
COMMIT;
