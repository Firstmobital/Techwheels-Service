-- Rollback of DBL-0327. The two job card employees keep working as before.
BEGIN;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'ai-os-ready-qc';
DROP TRIGGER IF EXISTS ai_os_ready_qc_done ON public.ai_os_tasks;
DROP FUNCTION IF EXISTS public.trg_ai_os_ready_qc_done();
DROP FUNCTION IF EXISTS public.ai_os_ready_qc_queue(text, bigint);
UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(), error = 'Ready For QC check removed' WHERE input ? 'ready_qc' AND status = 'queued';
UPDATE public.ai_control_agent_registry a
   SET access = jsonb_set(a.access - 'ready_qc' #- '{workflow_authorization,payment_fields}' #- '{workflow_authorization,protected_fields}', '{browser,deny_texts}',
     (a.access->'browser'->'deny_texts') - 'Job Entry Complete' - 'Ready For Resale' - 'Total Loss Vehicle' - 'Accidental Chassis')
 WHERE a.id IN ('e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001') AND a.access ? 'ready_qc';
COMMIT;
