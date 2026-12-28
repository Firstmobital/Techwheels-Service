-- DBL-0332 — AI estimate (DBL-0328), two decisions of the owner (28 Dec 2026):
--  1. The estimate uses only the photos and video attached on the estimate screen. Receiving photos are not shown there,
--     not given to the AI and do not count for the start.
--  2. The first task of a car is made 3 minutes after the last photo or video, so that staff can add all photos (one photo
--     and the video are enough; a made task locks the photos). The sweep runs every minute instead of every 5.
-- Replaces bodyshop_ai_estimate_photos and bodyshop_ai_estimate_queue (one new WHEN). Safe to run twice.
-- Rollback: run these two functions and the cron.schedule of 20261231570000_bodyshop_ai_estimate_DBL_0328.sql again.
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_photos(p_card_id integer)
RETURNS TABLE (slot text, source text, media_id bigint, storage_bucket text, storage_path text, content_type text, taken_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
  SELECT m.slot, 'estimate'::text, m.id, m.storage_bucket, m.storage_path, m.content_type, m.created_at
    FROM public.bodyshop_estimate_media m WHERE m.repair_card_id = p_card_id AND m.kind = 'photo' AND m.is_active $$;

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_queue(p_card_id integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s public.bodyshop_ai_estimate_settings; k public.bodyshop_repair_cards; e public.bodyshop_ai_estimates; m public.bodyshop_estimate_media;
  v_reg text; v_model text; v_km integer; v_ch text[]; v_ev boolean; v_known boolean; v_kind text; v_agent uuid; v_n integer; v_why text; v_task uuid;
BEGIN
  SELECT * INTO s FROM public.bodyshop_ai_estimate_settings WHERE id = 1;
  IF NOT coalesce(s.enabled, false) THEN RETURN 'off'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('bodyshop_ai_estimate:' || p_card_id));
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND OR k.overall_status <> 'active' OR k.step IS DISTINCT FROM 2::smallint THEN RETURN 'not_at_step_2'; END IF;
  IF coalesce(k.estimated_amount, 0) > 0 THEN RETURN 'has_estimate'; END IF;
  IF s.branches IS NOT NULL AND NOT (coalesce(k.branch, '') = ANY (s.branches)) THEN RETURN 'branch_off'; END IF;
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE repair_card_id = p_card_id FOR UPDATE;
  IF FOUND AND e.status <> 'collecting' THEN RETURN 'already_' || e.status; END IF;
  SELECT count(*) INTO v_n FROM public.bodyshop_ai_estimate_photos(p_card_id) p WHERE p.slot IS NOT NULL;
  SELECT * INTO m FROM public.bodyshop_estimate_media x WHERE x.repair_card_id = p_card_id AND x.kind = 'video' AND x.is_active;
  IF v_n < s.min_photos OR m.id IS NULL THEN RETURN 'collecting'; END IF;
  IF m.transcript_status IN ('queued', 'processing') THEN RETURN 'writing_down_voice'; END IF;

  v_reg := upper(regexp_replace(coalesce(k.reg_number, ''), '[^A-Za-z0-9]', '', 'g'));
  SELECT nullif(btrim(r.model), ''), r.km_reading INTO v_model, v_km FROM public.service_reception_entries r WHERE r.id = k.reception_entry_id;
  SELECT array_agg(DISTINCT upper(btrim(a.chassis_no))) FILTER (WHERE btrim(coalesce(a.chassis_no, '')) <> ''),
         bool_or(upper(btrim(a.powertrain_type)) = 'EV'), bool_or(btrim(coalesce(a.powertrain_type, '')) <> '')
    INTO v_ch, v_ev, v_known FROM public.all_service_data a WHERE v_reg <> '' AND upper(btrim(a.vehicle_registration_number)) = v_reg;
  -- The same EV / PV rule as the job card employees (DBL-0310, DBL-0324). "portal" is not used: it is wrong for some EV cars.
  v_kind := CASE WHEN coalesce(v_model, '') ~* '\mev\M' OR coalesce(v_ev, false) THEN 'EV' ELSE 'PV' END;
  v_agent := CASE v_kind WHEN 'EV' THEN s.ev_agent_id ELSE s.pv_agent_id END;
  v_why := CASE
    WHEN v_reg = '' THEN 'The car number is missing.'
    WHEN v_model IS NULL AND NOT coalesce(v_known, false) THEN 'The model is missing, so EV or PV is not certain.'
    WHEN v_agent IS NULL THEN 'The ' || v_kind || ' estimate employee is not set up yet.'
    WHEN NOT EXISTS (SELECT 1 FROM public.ai_control_agent_registry a WHERE a.id = v_agent AND NOT a.archived AND a.status IS DISTINCT FROM 'paused')
      THEN 'The ' || v_kind || ' estimate employee is paused.'
    WHEN coalesce(e.attempts, 0) >= 5 THEN 'Tried 5 times. Please make this estimate yourself.'
    -- first time only: once the task is made, photos are locked. "Send to the AI again" does not wait.
    WHEN coalesce(e.attempts, 0) = 0 AND EXISTS (SELECT 1 FROM public.bodyshop_estimate_media x WHERE x.repair_card_id = p_card_id AND x.is_active AND x.created_at > now() - interval '3 minutes')
      THEN 'The AI starts 3 minutes after your last photo or video. If you have more photos, add them now.' END;
  INSERT INTO public.bodyshop_ai_estimates AS x (repair_card_id, vehicle_kind, wait_reason) VALUES (p_card_id, v_kind, v_why)
  ON CONFLICT (repair_card_id) DO UPDATE SET vehicle_kind = excluded.vehicle_kind, wait_reason = excluded.wait_reason, updated_at = now()
  RETURNING * INTO e;
  IF v_why IS NOT NULL THEN RETURN v_why; END IF;

  -- No customer name or phone in the task: the employee does not need them.
  INSERT INTO public.ai_os_tasks (title, instruction, kind, agent_id, priority, input)
  VALUES ('Estimate: ' || v_reg,
    format(E'Make the repair estimate for this car from its photos, video and what staff said in the video.\nREG: %s\nMODEL: %s\nCHASSIS: %s\nJOB CARD: %s\nKM: %s\nPAYMENT: %s\n%s\n'
           'Save it as a draft. A person checks and approves it. You do not approve, attach a file, fill the amount or move the car. '
           'If you cannot do it from what is there, say what staff must do.',
           v_reg, coalesce(v_model, '-'), CASE WHEN cardinality(v_ch) = 1 THEN v_ch[1] ELSE 'not certain' END, coalesce(k.job_card_no, '-'),
           coalesce(v_km::text, '-'), coalesce(k.payment_type, '-'), coalesce('NOTE FROM STAFF: ' || e.staff_note || E'\n', '')),
    'event', v_agent, 6,
    jsonb_build_object('subject', 'estimate:' || p_card_id || ':' || (e.attempts + 1), 'bodyshop_estimate_id', e.id, 'repair_card_id', p_card_id,
                       'vehicle_kind', v_kind, 'reg', v_reg, 'chassis', CASE WHEN cardinality(v_ch) = 1 THEN v_ch[1] END))
  RETURNING id INTO v_task;
  UPDATE public.bodyshop_ai_estimates SET status = 'queued', task_id = v_task, attempts = attempts + 1, wait_reason = NULL,
         staff_reason = NULL, updated_at = now() WHERE id = e.id;
  RETURN 'queued';
END $$;

DO $do$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('bodyshop-ai-estimate-sweep', '* * * * *', 'SELECT public.bodyshop_ai_estimate_sweep()');
  END IF;
END $do$;
