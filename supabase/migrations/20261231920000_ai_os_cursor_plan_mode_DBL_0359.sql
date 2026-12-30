-- DBL-0359: re-queue RJ25/RJ60 after Cursor --mode plan fix (host deploy required).
BEGIN;

UPDATE public.ai_control_agent_registry
   SET status = 'idle', status_detail = NULL
 WHERE id IN ('e7a0c0de-0310-4000-a000-000000000001','e7a0c0de-0322-4000-a000-000000000001');

UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(),
  error = 'Superseded: Cursor plan mode fix (DBL-0359)'
WHERE id IN ('7709902d-9055-4aac-91e2-9ca4748e723a','80284b56-1790-4ccf-94fb-f16a7362f24c');

DO $$ BEGIN
  PERFORM public.ai_os_pv_job_card_queue(16257, now(), NULL);
  PERFORM public.ai_os_ev_job_card_queue(16369, now(), NULL);
  PERFORM public.ai_os_kick_runner('cursor-plan-mode', true);
END $$;

COMMIT;