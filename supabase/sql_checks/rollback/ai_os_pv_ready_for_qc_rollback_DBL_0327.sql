-- Rollback of DBL-0327. The employee is archived, not deleted, so its task history stays. The PV job card employee is not touched.
BEGIN;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'ai-os-pv-ready-qc';
DROP TRIGGER IF EXISTS ai_os_pv_ready_qc_done ON public.ai_os_tasks;
DROP FUNCTION IF EXISTS public.trg_ai_os_pv_ready_qc_done();
DROP FUNCTION IF EXISTS public.ai_os_pv_ready_qc_queue(bigint);
UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(), error = 'PV Ready For QC employee removed'
 WHERE agent_id = 'e7a0c0de-0327-4000-a000-000000000001' AND status = 'queued';
UPDATE public.ai_os_credentials SET agent_ids = array_remove(agent_ids, 'e7a0c0de-0327-4000-a000-000000000001'::uuid) WHERE name = 'tata-pv-dms-workshop';
UPDATE public.ai_control_agent_registry SET archived = true WHERE id = 'e7a0c0de-0327-4000-a000-000000000001';
COMMIT;
