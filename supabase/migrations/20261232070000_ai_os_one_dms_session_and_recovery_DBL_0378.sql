-- DBL-0378: AI employees work the same with every AI provider (database part).
--  1. A task is taken only when no other running task uses the same DMS login. Siebel allows one session per login.
--  2. An estimate that failed for a technical reason starts again at most 3 times (it was without end).
--  3. A job card stopped by the DMS "Session Warning" is checked again by itself. Its report was not recognised as
--     "login in use", so the car stayed stuck behind its own unsaved New click (RJ14UJ3598, 30 Dec 2026).
--  4. The action name of "a person has to look" had a broken first character since DBL-0364, so staff never got the note.
--  5. The two estimate employees are told that AI OS goes on by itself when the DMS login is in use.
-- Rollback: supabase/sql_checks/rollback/ai_os_one_dms_session_and_recovery_rollback_DBL_0378.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_dms_login(p_access jsonb)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  -- the same rule as dmsLoginCredential() in agent-server/src/dmsBrowser.js
  SELECT coalesce(nullif(p_access#>>'{browser,login,credential}', ''), nullif(p_access#>>'{browser,credentials,0}', ''));
$$;
REVOKE ALL ON FUNCTION public.ai_os_dms_login(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_dms_login(jsonb) TO service_role;

DO $do$
DECLARE d text; f regprocedure; r record;
BEGIN
  -- 1
  f := 'public.ai_os_runner_claim_tasks(text,text[],integer,text)'::regprocedure;
  d := pg_get_functiondef(f);
  IF position('ai_os_dms_login' IN d) = 0 THEN
    IF position('and not a.archived' IN d) = 0 THEN RAISE EXCEPTION 'ai_os_runner_claim_tasks looks different'; END IF;
    EXECUTE replace(d, 'and not a.archived', $x$and not a.archived
      -- DBL-0378: one running task for each DMS login; the others wait in the queue
      and not exists (
        select 1 from public.ai_os_tasks o join public.ai_control_agent_registry oa on oa.id = o.agent_id
        where o.status = 'running' and o.id <> q.id
          and public.ai_os_dms_login(oa.access) = public.ai_os_dms_login(a.access))$x$);
  END IF;
  -- 4
  FOR r IN SELECT p.oid, x.kind FROM (VALUES ('trg_ai_os_pv_job_card_done', 'pv'), ('trg_ai_os_ev_job_card_done', 'ev')) x(name, kind)
             JOIN pg_proc p ON p.proname = x.name AND p.pronamespace = 'public'::regnamespace LOOP
    d := pg_get_functiondef(r.oid);
    IF position(chr(1) IN d) > 0 THEN EXECUTE replace(d, chr(1) || '_job_card.', r.kind || '_job_card.'); END IF;
  END LOOP;
END $do$;

-- 2
CREATE OR REPLACE FUNCTION public.trg_bodyshop_ai_estimate_task()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates; v_tries int := coalesce((NEW.input->>'infra_retries')::int, 0);
BEGIN
  IF NEW.status = 'running' THEN
    UPDATE public.bodyshop_ai_estimates SET status = 'working', updated_at = now() WHERE task_id = NEW.id AND status = 'queued';
  ELSIF NEW.status = 'failed' AND v_tries < 3 AND public.ai_os_error_is_estimate_infra(NEW.error)
        AND NOT public.ai_os_estimate_task_saved_draft(NEW.id) THEN
    UPDATE public.ai_os_tasks SET status = 'queued', runner_id = NULL,
           error = left('Retrying after a technical interruption: ' || coalesce(NEW.error, ''), 480),
           input = NEW.input || jsonb_build_object('infra_retries', v_tries + 1),
           finished_at = NULL, attempts = 0, not_before = now() + make_interval(mins => 5 * (v_tries + 1))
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

-- 3
CREATE OR REPLACE FUNCTION public.ai_os_job_card_login_contention(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_text, '') ~* 'another AI employee is (signed in|using)|two sessions on one login|login is (already )?in use|lease.*wait|could not reserve the login|credential lease|workshop login|session warning|another siebel session|concurrent session';
$$;

-- 5
UPDATE public.ai_control_agent_registry SET instructions = replace(instructions,
  'A look-up that fails because the DMS login is in use: do the other steps and try once more. If it still fails, save the draft with empty rates and say so in the note. This is never a reason for estimate_needs_staff.',
  'A look-up that says STILL TO READ: ask again for exactly those. When the DMS cannot be used, AI OS keeps your work and goes on by itself later: then just end your turn. Never save a draft with rates missing only because the DMS did not answer. This is never a reason for estimate_needs_staff.')
 WHERE id = 'e7a0c0de-0330-4000-a000-000000000001';
UPDATE public.ai_control_agent_registry SET instructions = replace(instructions,
  'If it is not finished, do the rest first and try once more. Then, only because the DMS could not be read, leave labour rates empty and say it in the note.',
  'If it says STILL TO READ, ask again for exactly those. When the DMS cannot be used, AI OS keeps your work and goes on by itself later: then just end your turn. Never save a draft with rates missing only because the DMS did not answer.')
 WHERE id = 'e7a0c0de-0329-4000-a000-000000000001';

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.ai_control_agent_registry WHERE id IN ('e7a0c0de-0329-4000-a000-000000000001', 'e7a0c0de-0330-4000-a000-000000000001')
              AND position('STILL TO READ' IN instructions) = 0) THEN
    RAISE EXCEPTION 'DBL-0378: the instructions of an estimate employee look different'; END IF;
END $$;
COMMIT;
