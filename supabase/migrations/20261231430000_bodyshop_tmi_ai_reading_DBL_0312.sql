-- DBL-0312: the AI employee reads the claim papers itself (TMI claim intimation, after DBL-0311).
-- to_read → reading (edge function puts the papers as pictures into private storage) → papers → ai_reading (two tasks, one after
-- the other, that know nothing of each other) → compare → comparing (edge function) → ready | needs_staff. Filing is unchanged.
-- trial = reading test: goes the same way, ends in "trial", is never filed. Works while the filing is switched off.
ALTER TABLE public.bodyshop_tmi_intimations
  ADD COLUMN IF NOT EXISTS trial boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS papers jsonb NOT NULL DEFAULT '[]'::jsonb,      -- [{path, label, part}] in the bucket ai-os-agent-files, removed after comparing
  ADD COLUMN IF NOT EXISTS readings jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS ai_tries integer NOT NULL DEFAULT 0;
ALTER TABLE public.bodyshop_tmi_intimations DROP CONSTRAINT IF EXISTS bodyshop_tmi_intimations_status_check;
UPDATE public.bodyshop_tmi_intimations SET trial = true, status = 'trial' WHERE status LIKE 'trial%' AND NOT trial;
ALTER TABLE public.bodyshop_tmi_intimations ADD CONSTRAINT bodyshop_tmi_intimations_status_check CHECK (status IN
  ('to_read', 'reading', 'papers', 'ai_reading', 'compare', 'comparing', 'needs_staff', 'ready', 'filing', 'filed', 'unsure', 'trial'));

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

CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_take()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE i public.bodyshop_tmi_intimations; v_doc text;
BEGIN
  SELECT x.* INTO i FROM public.bodyshop_tmi_intimations x, public.bodyshop_tmi_settings s
   WHERE x.status IN ('to_read', 'compare') AND (x.trial OR s.enabled) ORDER BY x.state_at LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF i.status = 'compare' THEN
    v_doc := i.claim_doc_id;
    UPDATE public.bodyshop_tmi_intimations SET status = 'comparing', state_at = now() WHERE repair_card_id = i.repair_card_id;
  ELSE
    v_doc := public.bodyshop_tmi_claim_doc(i.repair_card_id);
    UPDATE public.bodyshop_tmi_intimations SET status = 'reading', read_count = read_count + 1, claim_doc_id = v_doc, papers = '[]', readings = '[]',
        ai_tries = 0, task_id = NULL, state_at = now() WHERE repair_card_id = i.repair_card_id;
  END IF;
  RETURN jsonb_build_object('phase', CASE WHEN i.status = 'compare' THEN 'compare' ELSE 'papers' END, 'card_id', i.repair_card_id, 'doc_id', v_doc,
    'papers', i.papers, 'readings', i.readings, 'facts', public.bodyshop_claim_intimation_facts(i.repair_card_id, NULL),
    'received', (SELECT to_char(coalesce(k.received_at, k.created_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') FROM public.bodyshop_repair_cards k WHERE k.id = i.repair_card_id));
END $$;

-- the pictures are ready for the AI employee
CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_save_papers(p_card_id integer, p_doc_id text, p_papers jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  UPDATE public.bodyshop_tmi_intimations SET status = 'papers', papers = p_papers, state_at = now(), updated_at = now()
   WHERE repair_card_id = p_card_id AND status = 'reading' AND claim_doc_id IS NOT DISTINCT FROM p_doc_id AND jsonb_array_length(p_papers) > 0;
  RETURN FOUND;
END $$;

-- what the reading task may see; nothing of the other reading
CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_papers(p_card_id integer, p_task uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('papers', i.papers,
    'received', to_char(coalesce(k.received_at, k.created_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'))
    FROM public.bodyshop_tmi_intimations i JOIN public.bodyshop_repair_cards k ON k.id = i.repair_card_id
   WHERE i.repair_card_id = p_card_id AND i.status = 'ai_reading' AND i.task_id = p_task
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_save_reading(p_card_id integer, p_task uuid, p_reading jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF jsonb_typeof(p_reading) IS DISTINCT FROM 'object' OR length(p_reading::text) > 5000 THEN RETURN false; END IF;
  UPDATE public.bodyshop_tmi_intimations SET readings = readings || jsonb_build_array(p_reading), task_id = NULL, state_at = now(), updated_at = now(),
      status = CASE WHEN jsonb_array_length(readings) >= 1 THEN 'compare' ELSE 'papers' END
   WHERE repair_card_id = p_card_id AND status = 'ai_reading' AND task_id = p_task;
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_save_read(p_card_id integer, p_doc_id text, p_details jsonb, p_doubts text[], p_notes text[])
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_status text; v_problems text[]; k public.bodyshop_repair_cards;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  v_problems := coalesce(p_doubts, '{}') || public.bodyshop_tmi_problems(coalesce(p_details, '{}'::jsonb), k.insurance_valid_date);
  IF public.bodyshop_tmi_branch(k.branch) IS NULL THEN v_problems := v_problems || 'The TMI portal details of this branch are not set up.'::text; END IF;
  -- typed by staff meanwhile, or another file: this reading is not used
  UPDATE public.bodyshop_tmi_intimations SET details = coalesce(p_details, '{}'::jsonb), problems = v_problems, notes = coalesce(p_notes, '{}'),
      source = 'ai', state_at = now(), updated_at = now(),
      status = CASE WHEN trial THEN 'trial' WHEN cardinality(v_problems) = 0 THEN 'ready' ELSE 'needs_staff' END
   WHERE repair_card_id = p_card_id AND status IN ('reading', 'comparing') AND claim_doc_id IS NOT DISTINCT FROM p_doc_id
  RETURNING status INTO v_status;
  RETURN v_status;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_get(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE i public.bodyshop_tmi_intimations; s public.bodyshop_tmi_settings;
BEGIN
  IF NOT coalesce(public.has_module_view('bodyshop_repair'), false) THEN RETURN jsonb_build_object('ok', false, 'error', 'Not allowed.'); END IF;
  SELECT * INTO s FROM public.bodyshop_tmi_settings WHERE id = 1;
  SELECT * INTO i FROM public.bodyshop_tmi_intimations WHERE repair_card_id = p_card_id AND NOT trial;
  RETURN jsonb_build_object('ok', true, 'enabled', coalesce(s.enabled, false), 'login_needed', s.login_needed_at IS NOT NULL,
    'browser_taken', EXISTS (SELECT 1 FROM public.ai_os_browser_sessions b WHERE b.agent_id = s.agent_id AND b.controller = 'human'),
    'status', i.status, 'details', coalesce(i.details, '{}'::jsonb), 'problems', to_jsonb(coalesce(i.problems, '{}')), 'notes', to_jsonb(coalesce(i.notes, '{}')),
    'claim_no', i.claim_no, 'filed_at', i.filed_at, 'state_at', i.state_at,
    'can_edit', coalesce(public.bodyshop_step_can_act(p_card_id, 3), false));
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_save(p_card_id integer, p_details jsonb, p_checked boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k public.bodyshop_repair_cards; v_status text; v_problems text[];
BEGIN
  IF NOT coalesce(public.bodyshop_step_can_act(p_card_id, 3), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change this car.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND OR NOT public.bodyshop_tmi_is_due(k) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only for cars in step 3 with policy type TMI, a policy no. and no claim no. yet.');
  END IF;
  IF p_details IS NULL OR jsonb_typeof(p_details) <> 'object' OR length(p_details::text) > 5000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The details could not be saved.');
  END IF;
  v_problems := public.bodyshop_tmi_problems(p_details, k.insurance_valid_date);
  IF public.bodyshop_tmi_branch(k.branch) IS NULL THEN v_problems := v_problems || 'The TMI portal details of this branch are not set up.'::text; END IF;
  IF cardinality(v_problems) > 0 THEN RETURN jsonb_build_object('ok', false, 'error', array_to_string(v_problems, ' ')); END IF;

  SELECT status INTO v_status FROM public.bodyshop_tmi_intimations WHERE repair_card_id = p_card_id FOR UPDATE;
  IF v_status = 'filing' THEN RETURN jsonb_build_object('ok', false, 'error', 'The AI employee is filing this car right now. Look again in a few minutes.'); END IF;
  IF v_status = 'unsure' THEN
    IF NOT coalesce(p_checked, false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'This claim may already be on the TMI portal. Check there first, then tick the box.');
    END IF;
    UPDATE public.ai_os_txn_ledger SET status = 'cleared', cleared_by = auth.uid(), cleared_reason = 'Checked on the TMI portal: no claim there', updated_at = now()
     WHERE lower(subject) = 'tmi-card:' || p_card_id AND kind = 'claim_notification' AND status <> 'cleared';
  END IF;
  INSERT INTO public.bodyshop_tmi_intimations AS i (repair_card_id, status, details, source, updated_by)
  VALUES (p_card_id, 'ready', p_details, 'staff', auth.uid())
  ON CONFLICT (repair_card_id) DO UPDATE SET status = 'ready', trial = false, task_id = NULL, details = excluded.details, source = 'staff', problems = '{}',
      state_at = now(), updated_by = excluded.updated_by, updated_at = now();
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (auth.uid(), 'bodyshop_tmi_intimation_details_saved', 'bodyshop_repair_card', p_card_id::text, p_details || jsonb_build_object('checked_portal', coalesce(p_checked, false)));
  RETURN jsonb_build_object('ok', true);
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_tmi_intimation_save_papers(integer, text, jsonb), public.bodyshop_tmi_intimation_papers(integer, uuid),
  public.bodyshop_tmi_intimation_save_reading(integer, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_tmi_intimation_save_papers(integer, text, jsonb), public.bodyshop_tmi_intimation_papers(integer, uuid),
  public.bodyshop_tmi_intimation_save_reading(integer, uuid, jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
