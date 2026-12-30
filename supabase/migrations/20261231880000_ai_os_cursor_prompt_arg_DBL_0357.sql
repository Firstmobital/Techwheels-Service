-- DBL-0357: recover RJ25/RJ60 job cards after Cursor CLI prompt argument fix (host deploy required).
BEGIN;

DO $recover$ BEGIN
  UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(),
    error = 'Superseded: Cursor CLI prompt argument fix (DBL-0357)'
  WHERE agent_id IN ('e7a0c0de-0310-4000-a000-000000000001','e7a0c0de-0322-4000-a000-000000000001')
    AND status IN ('queued','running','failed')
    AND input->>'reception_entry_id' IN ('16257','16369')
    AND NOT EXISTS (
      SELECT 1 FROM public.service_reception_entries r
       WHERE r.id::text = input->>'reception_entry_id' AND r.jc_number IS NOT NULL);

  PERFORM public.ai_os_pv_job_card_queue(16257, now(), NULL);
  PERFORM public.ai_os_ev_job_card_queue(16369, now(), NULL);
  PERFORM public.ai_os_kick_runner('cursor-prompt-fix', true);
END $recover$;

COMMIT;