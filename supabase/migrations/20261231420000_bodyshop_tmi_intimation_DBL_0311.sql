-- DBL-0311: Repair Tracker step 3. The AI employee files the claim intimation of TMI cars on the TMIBASL portal
-- and writes the claim number on the car.
--   1. bodyshop_tmi_settings: one row. OFF until a person switches it on. Which AI employee, and per branch the portal
--      workshop code, contacts and intimator. The values are data, set on the database, never in this file.
--   2. bodyshop_tmi_intimations: one row per car: accident details read from the claim form, and where the filing stands.
--   3. bodyshop_tmi_intimation_tick() every 2 minutes: car in step 3 with policy type TMI and no claim no. →
--      claim form is read (edge function bodyshop-tmi-intimation) → complete details: a task for the AI employee, one at a
--      time → claim no. on the car. Unclear or missing details, or a doubt on the portal: staff are asked, nothing is filed.
--   4. The portal's number (HCGTMINCLM…) is only the notification number; the insurer's own claim no. comes later. Payment
--      matching treats it as "not known yet", like BY MAIL, and the VISOF claim import replaces it with the insurer's number.
-- New tables + functions, one cron job, CREATE OR REPLACE of insurance_recon_claim_intimation_is_placeholder and
-- bodyshop_claim_intimation_import_process_row (one line each). No existing row is changed. Re-runnable.
-- Rollback: supabase/sql_checks/rollback/bodyshop_tmi_intimation_rollback_DBL_0311.sql

SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.bodyshop_tmi_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  agent_id uuid,
  -- { "<branch>": { "workshop": "<portal code>", "contact": "<mobile>", "email": "…", "intimator_name": "…", "intimator_mobile": "…" } }
  branches jsonb NOT NULL DEFAULT '{}'::jsonb,
  login_needed_at timestamptz,          -- the portal asked for a new sign-in (captcha: only a person can do it)
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.bodyshop_tmi_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
ALTER TABLE public.bodyshop_tmi_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_tmi_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.bodyshop_tmi_settings TO service_role;

CREATE TABLE IF NOT EXISTS public.bodyshop_tmi_intimations (
  repair_card_id integer PRIMARY KEY REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  -- to_read → reading → ready | needs_staff;  ready → filing → filed | needs_staff | unsure;  trial* = reading test, never filed
  status text NOT NULL DEFAULT 'to_read'
    CHECK (status IN ('to_read', 'reading', 'needs_staff', 'ready', 'filing', 'filed', 'unsure', 'trial_to_read', 'trial_reading', 'trial')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  problems text[] NOT NULL DEFAULT '{}',
  notes text[] NOT NULL DEFAULT '{}',
  source text NOT NULL DEFAULT 'ai' CHECK (source IN ('ai', 'staff')),
  claim_doc_id text,                     -- claim form that was read; a newer one is read again
  read_count integer NOT NULL DEFAULT 0,
  task_id uuid,
  claim_no text,
  filed_at timestamptz,
  state_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.bodyshop_tmi_intimations IS
  'Claim intimation of TMI cars on the TMIBASL portal by the AI employee: details, state, claim no. Written only by functions. DBL-0311.';
CREATE INDEX IF NOT EXISTS bodyshop_tmi_intimations_open_idx ON public.bodyshop_tmi_intimations (status, state_at) WHERE status <> 'filed';
ALTER TABLE public.bodyshop_tmi_intimations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_tmi_intimations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.bodyshop_tmi_intimations TO service_role;

-- ── What must be right before anything is filed (same rules for the AI and for staff) ──
CREATE OR REPLACE FUNCTION public.bodyshop_tmi_problems(d jsonb, p_policy_till date DEFAULT NULL)
RETURNS text[] LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
DECLARE
  p text[] := '{}';
  v_at timestamp;
  v_now timestamp := now() AT TIME ZONE 'Asia/Kolkata';
BEGIN
  IF coalesce(d->>'accident_date', '') !~ '^\d{4}-\d{2}-\d{2}$' THEN p := p || 'Accident date is missing or not clear.'::text; END IF;
  IF coalesce(d->>'accident_time', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' THEN p := p || 'Accident time (with am / pm) is missing or not clear.'::text; END IF;
  IF cardinality(p) = 0 THEN
    BEGIN
      v_at := ((d->>'accident_date') || ' ' || (d->>'accident_time'))::timestamp;
      IF v_at > v_now THEN p := p || 'The accident date and time are in the future.'::text;
      ELSIF v_at < v_now - interval '180 days' THEN p := p || 'The accident is more than 6 months ago. Check the date.'::text;
      ELSIF p_policy_till IS NOT NULL AND v_at::date > p_policy_till THEN p := p || 'The accident is after the policy ended.'::text; END IF;
    EXCEPTION WHEN OTHERS THEN p := p || 'Accident date is not a real date.'::text;
    END;
  END IF;
  IF btrim(coalesce(d->>'state', '')) = '' THEN p := p || 'State of the accident is missing.'::text; END IF;
  IF btrim(coalesce(d->>'city', '')) = '' THEN p := p || 'City of the accident is missing.'::text; END IF;
  IF coalesce(d->>'pincode', '') !~ '^[1-9]\d{5}$' THEN p := p || 'Pincode of the accident place is missing.'::text; END IF;
  IF coalesce(d->>'place', '') !~ '^[A-Za-z][A-Za-z ]{2,79}$' THEN p := p || 'Place of the accident is missing or not clear (letters and spaces only).'::text; END IF;
  IF coalesce(d->>'description', '') !~ '^[A-Za-z0-9 ]{20,250}$' THEN p := p || 'What happened is missing or not clear (20 to 250 letters, numbers and spaces only).'::text; END IF;
  IF coalesce(d->>'driver_name', '') !~ '^[A-Za-z][A-Za-z ]{1,59}$' THEN p := p || 'Driver name is missing or not clear (letters and spaces only).'::text; END IF;
  IF jsonb_typeof(d->'damage') IS DISTINCT FROM 'array' OR jsonb_array_length(d->'damage') = 0
     OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(d->'damage') x
                 WHERE x NOT IN ('front', 'front_left', 'front_right', 'rear', 'rear_left', 'rear_right', 'roof')) THEN
    p := p || 'Damaged side is missing or not clear.'::text;
  END IF;
  IF coalesce(d->>'loss', '') <> 'partial' THEN p := p || 'Only partial loss is filed automatically. File theft or total loss by hand.'::text; END IF;
  IF coalesce(d->>'third_party', '') <> 'no' THEN p := p || 'Third party loss, injury or police case is not clearly "no". Check it, or file this one by hand.'::text; END IF;
  RETURN p;
END $$;

-- The branch's portal details, or NULL when something is missing.
CREATE OR REPLACE FUNCTION public.bodyshop_tmi_branch(p_branch text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT b.value FROM public.bodyshop_tmi_settings s, jsonb_each(s.branches) b
   WHERE lower(btrim(b.key)) = lower(btrim(coalesce(p_branch, '')))
     AND b.value->>'workshop' <> '' AND b.value->>'contact' ~ '^[6-9]\d{9}$' AND b.value->>'email' LIKE '%@%'
     AND b.value->>'intimator_name' ~ '^[A-Za-z ]+$' AND b.value->>'intimator_mobile' ~ '^[6-9]\d{9}$' LIMIT 1
$$;

-- Does this car still need the intimation? Checked again right before filing.
CREATE OR REPLACE FUNCTION public.bodyshop_tmi_is_due(k public.bodyshop_repair_cards)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT k.overall_status = 'active' AND k.step = 3 AND k.insurance_type = 'TMI'
     AND coalesce(k.payment_type, 'insurance') = 'insurance' AND lower(btrim(coalesce(k.customer_type, ''))) NOT IN ('cash', 'foc')
     AND btrim(coalesce(k.claim_intimation_no, '')) = '' AND k.claim_intimated_at IS NULL
     AND btrim(coalesce(k.insurance_policy_no, '')) <> '' AND btrim(coalesce(k.reg_number, '')) <> ''
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_tmi_claim_doc(p_card_id integer)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT x.id::text FROM public.bodyshop_repair_card_documents x WHERE x.repair_card_id = p_card_id AND x.doc_key = 'doc_claim_form'
   ORDER BY x.uploaded_at DESC NULLS LAST, x.id DESC LIMIT 1
$$;

-- ── Every 2 minutes ─────────────────────────────────────────────────────────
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

  -- a reading that never came back
  UPDATE public.bodyshop_tmi_intimations SET state_at = now(),
      status = CASE WHEN status = 'trial_reading' THEN 'trial' WHEN read_count < 3 THEN 'to_read' ELSE 'needs_staff' END,
      problems = CASE WHEN read_count < 3 THEN problems ELSE ARRAY['The claim form could not be read automatically. Type the details.'] END
   WHERE status IN ('reading', 'trial_reading') AND state_at < now() - interval '10 minutes';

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
    ON CONFLICT (repair_card_id) DO NOTHING;
    -- a new claim form was uploaded and nobody typed the details meanwhile
    UPDATE public.bodyshop_tmi_intimations i SET status = 'to_read', read_count = 0, state_at = now()
     WHERE i.status = 'needs_staff' AND i.source = 'ai' AND i.claim_doc_id IS DISTINCT FROM public.bodyshop_tmi_claim_doc(i.repair_card_id)
       AND public.bodyshop_tmi_claim_doc(i.repair_card_id) IS NOT NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM public.bodyshop_tmi_intimations WHERE status = 'trial_to_read' OR (s.enabled AND status = 'to_read'))
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    PERFORM net.http_post(
      url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/bodyshop-tmi-intimation',
      headers := jsonb_build_object('Content-Type', 'application/json'), body := '{}'::jsonb, timeout_milliseconds := 150000);
  END IF;

  IF NOT s.enabled OR s.agent_id IS NULL THEN RETURN; END IF;

  -- after a person signed in again the page is inside the portal
  IF s.login_needed_at IS NOT NULL THEN
    SELECT b.url INTO v_url FROM public.ai_os_browser_sessions b WHERE b.agent_id = s.agent_id AND b.updated_at > s.login_needed_at;
    IF coalesce(v_url, '') !~* '^https://[^/]+/(TMIBASLAPP|Claim)/' OR v_url ~* 'login' THEN RETURN; END IF;
    UPDATE public.bodyshop_tmi_settings SET login_needed_at = NULL, updated_at = now() WHERE id = 1;
  END IF;

  -- one car at a time, and only while the AI employee is free and no person has taken over its browser
  IF EXISTS (SELECT 1 FROM public.ai_os_browser_sessions b WHERE b.agent_id = s.agent_id AND b.controller = 'human')
     OR EXISTS (SELECT 1 FROM public.bodyshop_tmi_intimations WHERE status = 'filing')
     OR EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.agent_id = s.agent_id AND t.status IN ('queued', 'running', 'awaiting_approval', 'waiting'))
     OR NOT EXISTS (SELECT 1 FROM public.ai_control_agent_registry a WHERE a.id = s.agent_id AND NOT a.archived AND coalesce(a.status, '') <> 'paused')
  THEN RETURN; END IF;
  SELECT i.repair_card_id, k.reg_number INTO r FROM public.bodyshop_tmi_intimations i JOIN public.bodyshop_repair_cards k ON k.id = i.repair_card_id
   WHERE i.status = 'ready' AND public.bodyshop_tmi_is_due(k) AND public.bodyshop_tmi_branch(k.branch) IS NOT NULL
   ORDER BY i.state_at LIMIT 1 FOR UPDATE OF i SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.ai_os_tasks (title, instruction, kind, agent_id, priority, max_attempts, input)
  VALUES (left('TMI claim intimation: ' || r.reg_number, 200),
          'Call the tool file_tmi_claim once. It files the claim intimation of this car on the TMI portal and saves the claim number on the repair card. '
          || 'Then report its answer in one or two short sentences. Never call it a second time.',
          'task', s.agent_id, 7, 1, jsonb_build_object('supervised', true, 'subject', 'tmi-card:' || r.repair_card_id, 'tmi_card_id', r.repair_card_id))
  RETURNING id INTO v_task;
  UPDATE public.bodyshop_tmi_intimations SET status = 'filing', task_id = v_task, state_at = now(), updated_at = now() WHERE repair_card_id = r.repair_card_id;
END $$;

-- ── Reading (service role, edge function) ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_take()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_card integer; v_doc text;
BEGIN
  SELECT i.repair_card_id INTO v_card FROM public.bodyshop_tmi_intimations i, public.bodyshop_tmi_settings s
   WHERE i.status = 'trial_to_read' OR (s.enabled AND i.status = 'to_read') ORDER BY i.state_at LIMIT 1 FOR UPDATE OF i SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_doc := public.bodyshop_tmi_claim_doc(v_card);
  UPDATE public.bodyshop_tmi_intimations SET status = CASE WHEN status = 'trial_to_read' THEN 'trial_reading' ELSE 'reading' END,
      read_count = read_count + 1, claim_doc_id = v_doc, state_at = now() WHERE repair_card_id = v_card;
  RETURN jsonb_build_object('card_id', v_card, 'doc_id', v_doc, 'facts', public.bodyshop_claim_intimation_facts(v_card, NULL));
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
      status = CASE WHEN status = 'trial_reading' THEN 'trial' WHEN cardinality(v_problems) = 0 THEN 'ready' ELSE 'needs_staff' END
   WHERE repair_card_id = p_card_id AND status IN ('reading', 'trial_reading') AND claim_doc_id IS NOT DISTINCT FROM p_doc_id
  RETURNING status INTO v_status;
  RETURN v_status;
END $$;

-- ── Filing (service role, the AI employee's tool) ───────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_job(p_card_id integer, p_task uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE i public.bodyshop_tmi_intimations; k public.bodyshop_repair_cards; v_problems text[]; v_branch jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_tmi_settings WHERE id = 1 AND enabled) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Automatic TMI intimation is switched off.');
  END IF;
  SELECT * INTO i FROM public.bodyshop_tmi_intimations WHERE repair_card_id = p_card_id;
  IF NOT FOUND OR i.status <> 'filing' OR i.task_id IS DISTINCT FROM p_task THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This car is not waiting to be filed by this task.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT public.bodyshop_tmi_is_due(k) THEN RETURN jsonb_build_object('ok', false, 'error', 'This car no longer needs the intimation.'); END IF;
  v_problems := public.bodyshop_tmi_problems(i.details, k.insurance_valid_date);
  v_branch := public.bodyshop_tmi_branch(k.branch);
  IF cardinality(v_problems) > 0 OR v_branch IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', coalesce(v_problems[1], 'The TMI portal details of this branch are not set up.'));
  END IF;
  RETURN jsonb_build_object('ok', true, 'card_id', k.id, 'reg_number', upper(regexp_replace(k.reg_number, '[^0-9A-Za-z]', '', 'g')),
    'policy_no', btrim(k.insurance_policy_no), 'details', i.details, 'branch', v_branch);
END $$;

-- p_outcome: filed (with the portal's number) | login | busy (try again later) | stopped (Submit not pressed) | unsure (Submit pressed, no number seen)
CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_finish(p_card_id integer, p_task uuid, p_outcome text, p_claim_no text, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_no text := upper(btrim(coalesce(p_claim_no, '')));
  v_outcome text := p_outcome;
  v_saved integer;
BEGIN
  PERFORM 1 FROM public.bodyshop_tmi_intimations WHERE repair_card_id = p_card_id AND status = 'filing' AND task_id IS NOT DISTINCT FROM p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'This car is not being filed by this task.'); END IF;
  IF v_outcome NOT IN ('filed', 'login', 'busy', 'stopped', 'unsure') THEN RAISE EXCEPTION 'Invalid outcome %', p_outcome USING ERRCODE = '22023'; END IF;
  IF v_outcome = 'filed' AND v_no !~ '^[A-Z]{6,12}\d{4,10}$' THEN v_outcome := 'unsure'; END IF;
  -- whatever the caller says: once Submit was started, "not filed" is only believed from a person
  IF v_outcome <> 'filed' AND EXISTS (SELECT 1 FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = 'tmi-card:' || p_card_id
       AND l.kind = 'claim_notification' AND l.status IN ('started', 'unknown', 'done')) THEN v_outcome := 'unsure'; END IF;

  IF v_outcome = 'filed' THEN
    UPDATE public.bodyshop_tmi_intimations SET status = 'filed', claim_no = v_no, filed_at = now(), problems = '{}', state_at = now(), updated_at = now()
     WHERE repair_card_id = p_card_id;
    -- the number stays in this table even if the card refuses it; the stage guard is passed like the claim import does (DBL-0162)
    BEGIN
      PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
      UPDATE public.bodyshop_repair_cards SET claim_intimation_no = v_no, claim_intimated_at = coalesce(claim_intimated_at, now()), updated_at = now()
       WHERE id = p_card_id AND btrim(coalesce(claim_intimation_no, '')) = '';
      GET DIAGNOSTICS v_saved = ROW_COUNT;
      PERFORM set_config('bodyshop.bypass_operational_write_guard', '0', true);
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.bodyshop_tmi_intimations SET notes = notes || left('Type the claim no. on the car: it could not be saved by itself (' || SQLERRM || ').', 400) WHERE repair_card_id = p_card_id;
      RETURN jsonb_build_object('ok', true, 'outcome', 'filed', 'saved', false, 'why', SQLERRM);
    END;
    RETURN jsonb_build_object('ok', true, 'outcome', 'filed', 'saved', v_saved = 1);
  END IF;
  IF v_outcome = 'login' THEN UPDATE public.bodyshop_tmi_settings SET login_needed_at = now(), updated_at = now() WHERE id = 1; END IF;
  UPDATE public.bodyshop_tmi_intimations SET state_at = now(), updated_at = now(),
      status = CASE v_outcome WHEN 'login' THEN 'ready' WHEN 'busy' THEN 'ready' WHEN 'unsure' THEN 'unsure' ELSE 'needs_staff' END,
      -- staff must look before it is tried again
      source = CASE WHEN v_outcome = 'stopped' THEN 'staff' ELSE source END,
      problems = CASE WHEN v_outcome IN ('login', 'busy') THEN '{}'::text[] ELSE ARRAY[left(coalesce(nullif(btrim(p_note), ''), 'Not finished.'), 500)] END
   WHERE repair_card_id = p_card_id;
  RETURN jsonb_build_object('ok', true, 'outcome', v_outcome);
END $$;

-- ── Car screen (staff) ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_tmi_intimation_get(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE i public.bodyshop_tmi_intimations; s public.bodyshop_tmi_settings;
BEGIN
  IF NOT coalesce(public.has_module_view('bodyshop_repair'), false) THEN RETURN jsonb_build_object('ok', false, 'error', 'Not allowed.'); END IF;
  SELECT * INTO s FROM public.bodyshop_tmi_settings WHERE id = 1;
  SELECT * INTO i FROM public.bodyshop_tmi_intimations WHERE repair_card_id = p_card_id AND status NOT LIKE 'trial%';
  RETURN jsonb_build_object('ok', true, 'enabled', coalesce(s.enabled, false), 'login_needed', s.login_needed_at IS NOT NULL,
    'browser_taken', EXISTS (SELECT 1 FROM public.ai_os_browser_sessions b WHERE b.agent_id = s.agent_id AND b.controller = 'human'),
    'status', i.status, 'details', coalesce(i.details, '{}'::jsonb), 'problems', to_jsonb(coalesce(i.problems, '{}')), 'notes', to_jsonb(coalesce(i.notes, '{}')),
    'claim_no', i.claim_no, 'filed_at', i.filed_at, 'state_at', i.state_at,
    'can_edit', coalesce(public.bodyshop_step_can_act(p_card_id, 3), false));
END $$;

-- Staff typed or corrected the details: the car is filed with exactly these.
-- p_checked: after "unsure" a person looked on the portal and the claim is NOT there.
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
  ON CONFLICT (repair_card_id) DO UPDATE SET status = 'ready', details = excluded.details, source = 'staff', problems = '{}',
      state_at = now(), updated_by = excluded.updated_by, updated_at = now();
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (auth.uid(), 'bodyshop_tmi_intimation_details_saved', 'bodyshop_repair_card', p_card_id::text, p_details || jsonb_build_object('checked_portal', coalesce(p_checked, false)));
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── The portal's number is not the insurer's claim no. ──────────────────────
CREATE OR REPLACE FUNCTION public.insurance_recon_claim_intimation_is_placeholder(p_claim text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO 'public' AS $$
  SELECT CASE
    WHEN nullif(btrim(p_claim), '') IS NULL THEN true
    WHEN upper(btrim(p_claim)) ~ '^HCGTMINCLM\d+$' THEN true   -- DBL-0311: TMI portal notification no.
    WHEN upper(btrim(p_claim)) IN (
      'BY MAIL', 'BY MAIL.', 'BYMAIL', 'MAIL CLAIM', 'MAIL', 'BY EMAIL', 'BYEMAIL',
      'TBA', 'NA', 'N/A', 'PENDING', 'UNKNOWN', 'NIL'
    ) THEN true
    ELSE upper(regexp_replace(btrim(p_claim), '[^0-9A-Z]', '', 'g')) IN (
      'BYMAIL', 'MAILCLAIM', 'MAIL', 'BYEMAIL', 'TBA', 'NA', 'PENDING', 'UNKNOWN', 'NIL'
    )
  END;
$$;

-- as in DBL-0162, plus the two marked lines
CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_import_process_row(p_row_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_row public.bodyshop_claim_intimation_import_rows%ROWTYPE;
  v_jc text;
  v_claim text;
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_existing text;
  v_card_id integer;
BEGIN
  SELECT * INTO v_row
  FROM public.bodyshop_claim_intimation_import_rows
  WHERE id = p_row_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_row.import_status <> 'pending' THEN
    RETURN;
  END IF;

  v_jc := public._bodyshop_clean_visof_token(v_row.job_card_no);
  v_claim := public._bodyshop_clean_visof_token(v_row.ic_claim_number);

  IF v_claim IS NULL THEN
    UPDATE public.bodyshop_claim_intimation_import_rows
    SET import_status = 'processed',
        result_status = 'error_no_claim',
        result_message = 'ic_claim_number is required (VISOF IC_CLAIM_NUMBER)',
        processed_at = now()
    WHERE id = p_row_id;
    RETURN;
  END IF;

  IF v_jc IS NULL OR v_jc = '-' THEN
    UPDATE public.bodyshop_claim_intimation_import_rows
    SET import_status = 'processed',
        result_status = 'error_no_card',
        result_message = 'job_card_no is required — match is by job card only (one reg can have many JCs)',
        processed_at = now()
    WHERE id = p_row_id;
    RETURN;
  END IF;

  SELECT c.* INTO v_card
  FROM public.bodyshop_repair_cards c
  WHERE c.job_card_no = v_jc
  ORDER BY c.id DESC
  LIMIT 1;

  IF NOT FOUND THEN
    UPDATE public.bodyshop_claim_intimation_import_rows
    SET import_status = 'processed',
        result_status = 'error_no_card',
        result_message = 'no repair card for job_card_no ' || v_jc,
        processed_at = now()
    WHERE id = p_row_id;
    RETURN;
  END IF;

  v_card_id := v_card.id;
  v_existing := public._bodyshop_clean_visof_token(v_card.claim_intimation_no);
  -- DBL-0311: the TMI portal's notification no. gives way to the insurer's claim no.
  IF v_existing ~* '^HCGTMINCLM\d+$' AND v_claim !~* '^HCGTMINCLM\d+$' THEN v_existing := NULL; END IF;

  IF v_existing IS NOT NULL THEN
    IF public.normalize_insurance_claim_no(v_existing) = public.normalize_insurance_claim_no(v_claim) THEN
      UPDATE public.bodyshop_claim_intimation_import_rows
      SET import_status = 'processed',
          result_status = 'skipped_same',
          repair_card_id = v_card_id,
          previous_claim_intimation_no = v_existing,
          applied_claim_intimation_no = v_existing,
          result_message = 'claim already matches (normalized)',
          processed_at = now()
      WHERE id = p_row_id;
      RETURN;
    END IF;

    IF NOT v_row.allow_overwrite THEN
      UPDATE public.bodyshop_claim_intimation_import_rows
      SET import_status = 'processed',
          result_status = 'skipped_conflict',
          repair_card_id = v_card_id,
          previous_claim_intimation_no = v_existing,
          result_message = 'card has a different claim; set allow_overwrite=true to replace',
          processed_at = now()
      WHERE id = p_row_id;
      RETURN;
    END IF;
  END IF;

  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);

  UPDATE public.bodyshop_repair_cards
  SET claim_intimation_no = v_claim,
      updated_at = now()
  WHERE id = v_card_id;

  UPDATE public.bodyshop_claim_intimation_import_rows
  SET import_status = 'processed',
      result_status = 'applied',
      repair_card_id = v_card_id,
      previous_claim_intimation_no = v_existing,
      applied_claim_intimation_no = v_claim,
      result_message = CASE
        WHEN v_existing IS NULL THEN 'filled blank claim_intimation_no'
        ELSE 'overwrote existing claim_intimation_no'
      END,
      processed_at = now()
  WHERE id = p_row_id;
END;
$$;

REVOKE ALL ON FUNCTION public.bodyshop_tmi_problems(jsonb, date), public.bodyshop_tmi_branch(text), public.bodyshop_tmi_claim_doc(integer),
  public.bodyshop_tmi_is_due(public.bodyshop_repair_cards), public.bodyshop_tmi_intimation_tick(), public.bodyshop_tmi_intimation_take(),
  public.bodyshop_tmi_intimation_save_read(integer, text, jsonb, text[], text[]), public.bodyshop_tmi_intimation_job(integer, uuid),
  public.bodyshop_tmi_intimation_finish(integer, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_tmi_intimation_take(), public.bodyshop_tmi_intimation_save_read(integer, text, jsonb, text[], text[]),
  public.bodyshop_tmi_intimation_job(integer, uuid), public.bodyshop_tmi_intimation_finish(integer, uuid, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.bodyshop_tmi_intimation_get(integer), public.bodyshop_tmi_intimation_save(integer, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_tmi_intimation_get(integer), public.bodyshop_tmi_intimation_save(integer, jsonb, boolean) TO authenticated;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('bodyshop-tmi-intimation-tick', '*/2 * * * *', 'SELECT public.bodyshop_tmi_intimation_tick();');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
