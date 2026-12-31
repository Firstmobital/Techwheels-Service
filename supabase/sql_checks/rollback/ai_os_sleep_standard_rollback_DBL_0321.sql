-- Rollback of DBL-0321: timers as before, no event triggers.
BEGIN;

DROP TRIGGER IF EXISTS zz_bodyshop_tmi_event ON public.bodyshop_repair_card_documents;
DROP TRIGGER IF EXISTS zzzz_bodyshop_tmi_event ON public.bodyshop_repair_cards;
DROP TRIGGER IF EXISTS zz_bodyshop_tmi_event ON public.bodyshop_tmi_intimations;
DROP TRIGGER IF EXISTS zz_bodyshop_tmi_event ON public.bodyshop_tmi_settings;
DROP TRIGGER IF EXISTS zz_bodyshop_tmi_event ON public.ai_os_tasks;
DROP TRIGGER IF EXISTS zz_bodyshop_tmi_event ON public.ai_os_browser_sessions;
DROP FUNCTION IF EXISTS public.trg_bodyshop_tmi_event();

CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s public.bodyshop_tmi_settings;
  r record;
  v_task uuid;
  v_url text;
BEGIN
  SELECT * INTO s FROM public.bodyshop_tmi_settings WHERE id = 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;

  -- the edge function never came back (preparing the papers, or comparing the two readings)
  UPDATE public.bodyshop_tmi_intimations SET state_at = now(), read_count = read_count + CASE WHEN status = 'comparing' THEN 1 ELSE 0 END,
      status = CASE WHEN read_count >= 3 THEN CASE WHEN trial THEN 'trial' ELSE 'needs_staff' END WHEN status = 'comparing' THEN 'compare' ELSE 'to_read' END,
      problems = CASE WHEN read_count < 3 THEN problems ELSE ARRAY['The claim form could not be read automatically. Type the details.'] END
   WHERE status IN ('reading', 'comparing') AND state_at < now() - interval '10 minutes';

  -- a reading task of the AI employee that ended without a reading: another try, five tasks at most
  UPDATE public.bodyshop_tmi_intimations i SET state_at = now(), task_id = NULL,
      status = CASE WHEN i.ai_tries < 5 THEN 'papers' WHEN i.trial THEN 'trial' ELSE 'needs_staff' END,
      problems = CASE WHEN i.ai_tries < 5 THEN i.problems ELSE ARRAY['The AI employee could not read the claim form. Type the details.'] END
   WHERE i.status = 'ai_reading' AND i.state_at < now() - interval '1 minute'
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.id = i.task_id AND t.status NOT IN ('completed', 'failed', 'cancelled'));

  -- a filing whose task ended without an answer: after Submit may have been pressed nobody files again without a check
  FOR r IN SELECT i.repair_card_id, i.task_id FROM public.bodyshop_tmi_intimations i LEFT JOIN public.ai_os_tasks t ON t.id = i.task_id
            WHERE i.status = 'filing' AND i.state_at < now() - interval '1 minute'
              AND (t.id IS NULL OR t.status IN ('completed', 'failed', 'cancelled')) LOOP
    PERFORM public.bodyshop_tmi_intimation_finish(r.repair_card_id, r.task_id, 'stopped', NULL, 'The AI employee stopped before it was finished.');
  END LOOP;

  IF s.enabled THEN
    INSERT INTO public.bodyshop_tmi_intimations (repair_card_id)
    SELECT k.id FROM public.bodyshop_repair_cards k
     WHERE k.step = 3 AND k.insurance_type = 'TMI' AND public.bodyshop_tmi_is_due(k) AND public.bodyshop_tmi_claim_doc(k.id) IS NOT NULL
    ON CONFLICT (repair_card_id) DO UPDATE SET status = 'to_read', trial = false, read_count = 0, state_at = now()
      WHERE bodyshop_tmi_intimations.status = 'trial';
    -- a new claim form was uploaded and nobody typed the details meanwhile
    UPDATE public.bodyshop_tmi_intimations i SET status = 'to_read', read_count = 0, state_at = now()
     WHERE i.status = 'needs_staff' AND i.source = 'ai' AND i.claim_doc_id IS DISTINCT FROM public.bodyshop_tmi_claim_doc(i.repair_card_id)
       AND public.bodyshop_tmi_claim_doc(i.repair_card_id) IS NOT NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM public.bodyshop_tmi_intimations WHERE status IN ('to_read', 'compare') AND (trial OR s.enabled))
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    PERFORM net.http_post(
      url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/bodyshop-tmi-intimation',
      headers := jsonb_build_object('Content-Type', 'application/json'), body := '{}'::jsonb, timeout_milliseconds := 150000);
  END IF;

  -- one task at a time, and only while the AI employee is free
  IF s.agent_id IS NULL OR EXISTS (SELECT 1 FROM public.bodyshop_tmi_intimations WHERE status IN ('filing', 'ai_reading'))
     OR EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.agent_id = s.agent_id AND t.status IN ('queued', 'running', 'awaiting_approval', 'waiting'))
     OR NOT EXISTS (SELECT 1 FROM public.ai_control_agent_registry a WHERE a.id = s.agent_id AND NOT a.archived AND coalesce(a.status, '') <> 'paused')
  THEN RETURN; END IF;

  -- after a person signed in again the page is inside the portal
  IF s.login_needed_at IS NOT NULL THEN
    SELECT b.url INTO v_url FROM public.ai_os_browser_sessions b WHERE b.agent_id = s.agent_id AND b.updated_at > s.login_needed_at;
    IF coalesce(v_url, '') ~* '^https://[^/]+/(TMIBASLAPP|Claim)/' AND v_url !~* 'login' THEN
      UPDATE public.bodyshop_tmi_settings SET login_needed_at = NULL, updated_at = now() WHERE id = 1;
      s.login_needed_at := NULL;
    END IF;
  END IF;

  -- file a ready car: needs the portal signed in and no person at the AI employee's browser
  IF s.enabled AND s.login_needed_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_browser_sessions b WHERE b.agent_id = s.agent_id AND b.controller = 'human') THEN
    SELECT i.repair_card_id, k.reg_number INTO r FROM public.bodyshop_tmi_intimations i JOIN public.bodyshop_repair_cards k ON k.id = i.repair_card_id
     WHERE i.status = 'ready' AND public.bodyshop_tmi_is_due(k) AND public.bodyshop_tmi_branch(k.branch) IS NOT NULL
     ORDER BY i.state_at LIMIT 1 FOR UPDATE OF i SKIP LOCKED;
    IF FOUND THEN
      INSERT INTO public.ai_os_tasks (title, instruction, kind, agent_id, priority, max_attempts, input)
      VALUES (left('TMI claim intimation: ' || r.reg_number, 200),
              'Call the tool file_tmi_claim once. It files the claim intimation of this car on the TMI portal and saves the claim number on the repair card. '
              || 'Then report its answer in one or two short sentences. Never call it a second time.',
              'task', s.agent_id, 7, 1, jsonb_build_object('supervised', true, 'subject', 'tmi-card:' || r.repair_card_id, 'tmi_card_id', r.repair_card_id))
      RETURNING id INTO v_task;
      UPDATE public.bodyshop_tmi_intimations SET status = 'filing', task_id = v_task, state_at = now(), updated_at = now() WHERE repair_card_id = r.repair_card_id;
      RETURN;
    END IF;
  END IF;

  -- read a claim form: two tasks per car that know nothing of each other
  SELECT i.repair_card_id, k.reg_number INTO r FROM public.bodyshop_tmi_intimations i JOIN public.bodyshop_repair_cards k ON k.id = i.repair_card_id
   WHERE i.status = 'papers' AND (i.trial OR (s.enabled AND public.bodyshop_tmi_is_due(k)))
   ORDER BY i.state_at LIMIT 1 FOR UPDATE OF i SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.ai_os_tasks (title, instruction, kind, agent_id, priority, max_attempts, input)
  VALUES (left('Read claim form: ' || r.reg_number, 200),
          'Read the claim papers of this car. Call see_claim_papers for "form", then for "car". Then call save_claim_reading once with what you read. '
          || 'Then answer in one short sentence, without names or phone numbers.',
          'task', s.agent_id, 6, 1, jsonb_build_object('supervised', true, 'subject', 'tmi-read:' || r.repair_card_id, 'tmi_read_card_id', r.repair_card_id))
  RETURNING id INTO v_task;
  UPDATE public.bodyshop_tmi_intimations SET status = 'ai_reading', task_id = v_task, ai_tries = ai_tries + 1, state_at = now(), updated_at = now()
   WHERE repair_card_id = r.repair_card_id;
END $$;

CREATE OR REPLACE FUNCTION public.ai_os_cron_runner_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  BEGIN
    PERFORM public.ai_os_runner_recover_stale(120);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'ai_os_runner_recover_stale: %', SQLERRM;
  END;

  IF NOT coalesce((SELECT s.execution_enabled FROM public.ai_os_settings s WHERE id = 1), false) THEN
    RETURN;
  END IF;

  IF NOT (
    EXISTS (
      SELECT 1 FROM public.ai_os_tasks t
      WHERE t.status = 'running' OR (t.status = 'queued' AND (t.not_before IS NULL OR t.not_before <= now()))
      LIMIT 1
    )
    OR EXISTS (
      SELECT 1 FROM public.ai_os_workflow_runs r
      WHERE r.status IN ('queued', 'running')
      LIMIT 1
    )
    OR EXISTS (
      SELECT 1 FROM public.ai_os_events e
      WHERE e.created_at > now() - interval '2 minutes'
      LIMIT 1
    )
  ) THEN
    RETURN;
  END IF;

  PERFORM public.ai_os_kick_runner('cron', false);
END;
$function$;

DROP FUNCTION IF EXISTS public.bodyshop_tmi_intimation_tick_run();

UPDATE public.ai_control_agent_registry SET access = access #- '{browser,keep_open}' WHERE access->'browser' ? 'keep_open';

DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('bodyshop-tmi-intimation-tick', '*/2 * * * *', 'SELECT public.bodyshop_tmi_intimation_tick();');
    PERFORM cron.schedule('ai-os-runner-tick', '* * * * *', 'SELECT public.ai_os_cron_runner_tick();');
  END IF;
END $do$;

COMMIT;
