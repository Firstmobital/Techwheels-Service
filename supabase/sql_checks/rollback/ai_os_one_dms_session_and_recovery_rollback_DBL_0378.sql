-- Rollback of DBL-0378. The repaired action name (part 4) stays: the broken one was never wanted.
BEGIN;
DO $do$
DECLARE d text := pg_get_functiondef('public.ai_os_runner_claim_tasks(text,text[],integer,text)'::regprocedure);
BEGIN
  EXECUTE regexp_replace(d, '\n\s+-- DBL-0378: one running task.*?public\.ai_os_dms_login\(a\.access\)\)', '');
END $do$;
DROP FUNCTION IF EXISTS public.ai_os_dms_login(jsonb);
CREATE OR REPLACE FUNCTION public.trg_bodyshop_ai_estimate_task()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates;
BEGIN
  IF NEW.status = 'running' THEN
    UPDATE public.bodyshop_ai_estimates SET status = 'working', updated_at = now() WHERE task_id = NEW.id AND status = 'queued';
  ELSIF NEW.status = 'failed' AND NEW.attempts < NEW.max_attempts AND public.ai_os_error_is_estimate_infra(NEW.error)
        AND NOT public.ai_os_estimate_task_saved_draft(NEW.id) THEN
    UPDATE public.ai_os_tasks SET status = 'queued', runner_id = NULL,
           error = left('Retrying after a technical interruption: ' || coalesce(NEW.error, ''), 480),
           finished_at = NULL, attempts = GREATEST(0, NEW.attempts - 1), not_before = now() + interval '1 minute'
     WHERE id = NEW.id;
    UPDATE public.bodyshop_ai_estimates SET status = 'queued', staff_reason = NULL, updated_at = now()
     WHERE task_id = NEW.id AND status IN ('queued', 'working', 'needs_staff');
    RETURN NULL;
  ELSIF NEW.status IN ('completed', 'failed', 'cancelled') THEN
    IF public.ai_os_estimate_task_saved_draft(NEW.id) OR EXISTS (
         SELECT 1 FROM public.bodyshop_ai_estimates x WHERE x.task_id = NEW.id AND x.status = 'draft') THEN
      RETURN NULL;
    END IF;
    UPDATE public.bodyshop_ai_estimates SET status = 'needs_staff', updated_at = now(),
           staff_reason = 'The AI could not finish this estimate. Send it again, or make it yourself.'
     WHERE task_id = NEW.id AND status IN ('queued', 'working') RETURNING * INTO e;
    IF FOUND THEN PERFORM public.bodyshop_ai_estimate_alert(e.id, 'needs_staff'); END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'trg_bodyshop_ai_estimate_task: %', SQLERRM;
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION public.ai_os_job_card_login_contention(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_text, '') ~* 'another AI employee is signed in|two sessions on one login|login is in use|lease.*wait|could not reserve the login|credential lease|workshop login';
$$;
UPDATE public.ai_control_agent_registry SET instructions = replace(instructions,
  'A look-up that says STILL TO READ: ask again for exactly those. When the DMS cannot be used, AI OS keeps your work and goes on by itself later: then just end your turn. Never save a draft with rates missing only because the DMS did not answer. This is never a reason for estimate_needs_staff.',
  'A look-up that fails because the DMS login is in use: do the other steps and try once more. If it still fails, save the draft with empty rates and say so in the note. This is never a reason for estimate_needs_staff.')
 WHERE id = 'e7a0c0de-0330-4000-a000-000000000001';UPDATE public.ai_control_agent_registry SET instructions = replace(instructions,
  'If it says STILL TO READ, ask again for exactly those. When the DMS cannot be used, AI OS keeps your work and goes on by itself later: then just end your turn. Never save a draft with rates missing only because the DMS did not answer.',
  'If it is not finished, do the rest first and try once more. Then, only because the DMS could not be read, leave labour rates empty and say it in the note.')
 WHERE id = 'e7a0c0de-0329-4000-a000-000000000001';
COMMIT;
