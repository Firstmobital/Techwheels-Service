-- DBL-0370: Stale workshop login leases; WAITING on lease denial; retry RJ14.
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_job_card_login_contention(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_text, '') ~* 'another AI employee is signed in|two sessions on one login|login is in use|lease.*wait|could not reserve the login|credential lease|workshop login';
$$;

DELETE FROM public.ai_os_credential_leases l
 WHERE l.name = 'tata-pv-dms-workshop'
   AND NOT EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.id = l.task_id AND t.status = 'running');

DO $rj14$ BEGIN
  UPDATE public.ai_job_card_blocks SET code = 'session', updated_at = now(),
    reason = 'Workshop login lease aligned to task start; retry when login is free.'
   WHERE reception_entry_id = 16338;
  PERFORM public.ai_os_pv_job_card_queue(16338, now() + interval '2 minutes', jsonb_build_object('force', true, 'reason', 'DBL-0370 lease at task start'));
  PERFORM public.ai_os_kick_runner('dbl-0370-rj14', true);
END $rj14$;

COMMIT;