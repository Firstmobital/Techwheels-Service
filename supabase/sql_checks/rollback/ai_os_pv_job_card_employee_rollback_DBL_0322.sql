-- Rollback of DBL-0322. The employee is archived, not deleted, so its task history stays. EV is not touched.
-- The saved login "tata-pv-dms-workshop" is removed under AI OS -> Browser & Credentials.
BEGIN;
DROP TRIGGER IF EXISTS zz_ai_os_pv_job_card ON public.service_reception_entries;
DROP TRIGGER IF EXISTS zz_ai_os_pv_job_card_stop ON public.service_reception_entries;
DROP TRIGGER IF EXISTS ai_os_pv_job_card_done ON public.ai_os_tasks;
DROP FUNCTION IF EXISTS public.trg_ai_os_pv_job_card_reception();
DROP FUNCTION IF EXISTS public.trg_ai_os_pv_job_card_stop();
DROP FUNCTION IF EXISTS public.trg_ai_os_pv_job_card_done();
DROP FUNCTION IF EXISTS public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb);
UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(), error = 'PV Accident Job Card employee removed'
 WHERE agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND status = 'queued';
UPDATE public.ai_control_agent_registry SET archived = true WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
COMMIT;
