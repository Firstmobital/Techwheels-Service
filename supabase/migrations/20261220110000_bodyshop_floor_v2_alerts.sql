-- =============================================================================
-- Bodyshop Floor v2 — notifications (DBL-0211). Needs DBL-0210 (20261220100000_bodyshop_floor_v2.sql).
--
-- Applied to production 2026-12-13 (bodyshop_floor_v2_alerts_DBL_0211), after DBL-0210.
-- Local test: supabase/tests/bodyshop_steps/README.md (30_floor_alerts.test.sql)
--
-- Uses the existing sender (edge function bodyshop-notify: app push + WhatsApp template
-- bodyshop_team_alert_v1, same switches as the other team alerts). Nothing new is sent to customers.
--   * Car waiting for a team past its limit  → whole team, once per car arrival   (floor_waiting_team)
--   * Floor job overdue                      → whole team, repeats every alert_repeat_minutes (default 4 h)
--                                              while overdue, paused while on hold (floor_job_overdue)
--   * QC fail, extra damage, manager exception → already queued by DBL-0210 / the app (qc_fail,
--                                              extra_damage, floor_exception); the sender now words them.
--   * "Your turn: RJ.. painting"             → only the worker(s) of the job that can start now, once per
--                                              person, job and QC round (floor_your_turn, recipients employee:<code>)
--   * App "Problem…": "Booth not free" / "Colour not matching" now hold the car with the floor reasons
--     paint_booth / colour_mismatch (were "other").
--   * Manager control: bodyshop_floor_exceptions(from, to) lists "floor done without all jobs".
--
-- Not touched: customer messages, Accounts, existing alert types and their recipients.
-- Rollback: drop trigger zz_bodyshop_floor_your_turn and the functions created here; restore
-- bodyshop_alert_recipients / bodyshop_automation_tick from 20261219140000 and
-- bodyshop_floor_report_problem from 20261219130000. Rows already queued can stay (history).
-- =============================================================================

BEGIN;

-- ── 1. Recipients: one employee ('employee:<CODE>') besides the team and managers ──
-- An employee without an app login still gets WhatsApp (employee mobile); app push needs a login.
CREATE OR REPLACE FUNCTION public.bodyshop_alert_recipients(p_recipients text)
RETURNS TABLE (user_id uuid, name text, phone text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_code text;
BEGIN
  IF coalesce(p_recipients, '') LIKE 'employee:%' THEN
    v_code := upper(btrim(substr(p_recipients, 10)));
    IF v_code = '' THEN RETURN; END IF;
    RETURN QUERY
    SELECT DISTINCT ON (coalesce(u.id::text, e.employee_code)) u.id,
           coalesce(nullif(btrim(e.employee_name), ''), nullif(btrim(u.full_name), ''), 'Team'),
           coalesce(nullif(btrim(au.phone), ''), nullif(btrim(e.mobile_no), ''))
      FROM public.employee_master e
      LEFT JOIN public.user_employee_links l ON upper(btrim(l.employee_code)) = upper(btrim(e.employee_code)) AND l.is_active
      LEFT JOIN public.users u ON u.id = l.user_id AND u.is_active
      LEFT JOIN auth.users au ON au.id = u.id
     WHERE upper(btrim(e.employee_code)) = v_code AND coalesce(e.is_active, true)
     ORDER BY coalesce(u.id::text, e.employee_code), (u.id IS NULL);
    RETURN;
  END IF;
  RETURN QUERY
  SELECT DISTINCT ON (u.id) u.id, coalesce(nullif(btrim(e.employee_name), ''), nullif(btrim(u.full_name), ''), 'Team'),
         coalesce(nullif(btrim(au.phone), ''), nullif(btrim(e.mobile_no), ''))
    FROM public.users u
    JOIN public.user_employee_links l ON l.user_id = u.id AND l.is_active
    JOIN public.employee_master e ON e.employee_code = l.employee_code AND coalesce(e.is_active, true)
    LEFT JOIN auth.users au ON au.id = u.id
   WHERE u.is_active
     AND CASE coalesce(p_recipients, 'bodyshop_team')
           WHEN 'managers' THEN upper(coalesce(e.role, '')) LIKE '%BODYSHOP_MANAGER%'
           ELSE upper(coalesce(e.department, '')) ~ 'BODY ?SHOP'
                OR upper(coalesce(e.role, '')) LIKE '%SURVEY%'
                OR upper(coalesce(e.role, '')) LIKE '%BODYSHOP_MANAGER%'
         END
   ORDER BY u.id;
END $$;

-- ── 2. Waiting for a team past its limit; floor job overdue (cron tick) ─────────
-- Reads the same status as the board (bodyshop_floor_status_of). Only in shop hours, like the step alerts.
-- Rows are stamped with p_now (= now() from the cron tick) so the repeat window is measured on the same clock.
CREATE OR REPLACE FUNCTION public.bodyshop_queue_floor_alerts(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  r record;
  v_job jsonb;
  v_people text;
  v_next text;
  n integer := 0;
  m integer;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  IF NOT FOUND OR NOT coalesce(public.bodyshop_in_shop_hours(p_now), false) THEN RETURN 0; END IF;

  FOR r IN
    SELECT k.id, k.step, k.reg_number, k.job_card_no,
           public.bodyshop_floor_status_of(k, public.bodyshop_floor_assignment_for(k), p_now) AS st
      FROM public.bodyshop_repair_cards k
     WHERE k.overall_status = 'active' AND k.step = 5
  LOOP
    CONTINUE WHEN coalesce((r.st->>'floor_done')::boolean, false);
    CONTINUE WHEN c.pause_on_hold AND coalesce((r.st->>'on_hold')::boolean, false);
    SELECT j INTO v_job FROM jsonb_array_elements(r.st->'jobs') j WHERE j->>'key' = r.st->>'current_job';
    CONTINUE WHEN v_job IS NULL OR v_job->>'timing' IS DISTINCT FROM 'overdue';

    IF r.st->>'column' = 'waiting_team' THEN
      SELECT CASE WHEN r.st->'incharge' IS NULL OR jsonb_typeof(r.st->'incharge') = 'null' THEN 'Next: pick the floor incharge'
                  ELSE coalesce('Next: pick ' || (SELECT CASE j->>'key' WHEN 'denting' THEN 'denter' WHEN 'painting' THEN 'painter'
                                                                       WHEN 'rubbing' THEN 'rubbing' ELSE 'technician' END
                                                    FROM jsonb_array_elements(r.st->'jobs') WITH ORDINALITY AS t(j, o)
                                                   WHERE j->>'key' IN ('denting','painting','rubbing','fitting') AND j->>'status' = 'not_assigned'
                                                   ORDER BY o LIMIT 1), 'Next: start denting') END
        INTO v_next;
      INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, recipients, channel, payload, dedupe_key, created_at)
      VALUES (r.id, r.step, 'floor_waiting_team', c.alert_recipients, 'app+whatsapp',
              jsonb_build_object('reg_number', r.reg_number, 'job_card_no', r.job_card_no, 'arrived_at', r.st->>'arrived_at',
                                 'used_minutes', (v_job->>'used_minutes')::integer, 'limit_minutes', (v_job->>'limit_minutes')::integer,
                                 'incharge', r.st #>> '{incharge,name}', 'next', v_next),
              'arrived:' || coalesce(r.st->>'arrived_at', ''), p_now)
      ON CONFLICT DO NOTHING;
    ELSE
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.bodyshop_alert_log a
                             WHERE a.repair_card_id = r.id AND a.alert_type = 'floor_job_overdue' AND a.payload->>'job' = v_job->>'key'
                               AND a.created_at > p_now - make_interval(mins => c.alert_repeat_minutes));
      v_people := nullif(concat_ws(' + ', nullif(btrim(v_job #>> '{worker,name}'), ''), nullif(btrim(v_job #>> '{helper,name}'), '')), '');
      INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, recipients, channel, payload, created_at)
      VALUES (r.id, r.step, 'floor_job_overdue', c.alert_recipients, 'app+whatsapp',
              jsonb_build_object('reg_number', r.reg_number, 'job_card_no', r.job_card_no, 'job', v_job->>'key', 'job_label', v_job->>'label',
                                 'people', v_people, 'used_minutes', (v_job->>'used_minutes')::integer,
                                 'limit_minutes', (v_job->>'limit_minutes')::integer,
                                 'repeat', EXISTS (SELECT 1 FROM public.bodyshop_alert_log a
                                                    WHERE a.repair_card_id = r.id AND a.alert_type = 'floor_job_overdue'
                                                      AND a.payload->>'job' = v_job->>'key')),
              p_now);
    END IF;
    GET DIAGNOSTICS m = ROW_COUNT;
    n := n + m;
  END LOOP;
  RETURN n;
END $$;

-- Tick: same as DBL-0208 plus the floor alerts.
CREATE OR REPLACE FUNCTION public.bodyshop_automation_tick()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_overdue integer := 0;
  v_morning boolean := false;
  v_floor integer := 0;
  v_pending boolean;
BEGIN
  BEGIN v_overdue := public.bodyshop_queue_overdue_alerts(now());
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'overdue alerts: %', SQLERRM; END;
  BEGIN v_floor := public.bodyshop_queue_floor_alerts(now());
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'floor alerts: %', SQLERRM; END;
  BEGIN v_morning := public.bodyshop_queue_morning_summary(now());
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'morning summary: %', SQLERRM; END;
  SELECT EXISTS (SELECT 1 FROM public.bodyshop_alert_log WHERE status = 'pending' AND attempts < 3) INTO v_pending;
  IF v_pending THEN PERFORM public.bodyshop_invoke_notify(); END IF;
  IF EXISTS (SELECT 1 FROM public.bodyshop_doc_reads WHERE status = 'queued') THEN PERFORM public.bodyshop_invoke_doc_read(); END IF;
  RETURN jsonb_build_object('overdue_queued', v_overdue, 'floor_queued', v_floor, 'morning_queued', v_morning, 'pending', v_pending);
END $$;

-- ── 3. "Your turn": tell the worker(s) of the job that can start now ─────────────
-- Only when something changed for that person: the job that can start is a new one (the job before
-- was finished or not needed, or QC sent the car back), or they were just put on it. Saves that change
-- nothing about the open job (remarks, other jobs) send nothing, so people already working when this
-- is installed are not told again. Each person gets it once per job and QC round (dedupe_key).
-- Never blocks a save.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_floor_your_turn()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_step integer;
  v_key text;
  k public.bodyshop_repair_cards;
  s record;
  n integer := 0;
  m integer;
  v_same boolean := false;
BEGIN
  IF NEW.bs_floor_completed_at IS NOT NULL OR NOT coalesce(NEW.is_active, true) THEN RETURN NEW; END IF;
  v_step := public.bodyshop_floor_active_step(NEW);
  IF v_step IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards c
   WHERE c.id = NEW.repair_card_id
      OR (NEW.repair_card_id IS NULL AND upper(btrim(c.job_card_no)) = upper(btrim(NEW.job_card_number)))
   ORDER BY c.id DESC LIMIT 1;
  IF NOT FOUND OR k.overall_status <> 'active' OR k.step IS DISTINCT FROM 5 THEN RETURN NEW; END IF;
  v_key := public.bodyshop_floor_job_key(v_step);
  IF TG_OP = 'UPDATE' THEN
    v_same := OLD.bs_floor_completed_at IS NULL AND coalesce(OLD.is_active, true)
              AND public.bodyshop_floor_active_step(OLD) IS NOT DISTINCT FROM v_step
              AND coalesce(OLD.bs_floor_reopen_count, 0) = coalesce(NEW.bs_floor_reopen_count, 0);
  END IF;
  FOR s IN SELECT * FROM public.bodyshop_floor_slots(NEW) x
            WHERE x.step = v_step AND public._bodyshop_floor_role_slot_active(x.employee_code)
              AND x.work_status NOT IN ('completed', 'not_required')
  LOOP
    CONTINUE WHEN v_same AND EXISTS (SELECT 1 FROM public.bodyshop_floor_slots(OLD) o
                                      WHERE o.floor_role = s.floor_role
                                        AND upper(btrim(o.employee_code)) = upper(btrim(s.employee_code)));
    INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, recipients, channel, payload, dedupe_key)
    VALUES (k.id, k.step, 'floor_your_turn', 'employee:' || upper(btrim(s.employee_code)), 'app+whatsapp',
            jsonb_build_object('reg_number', k.reg_number, 'job_card_no', k.job_card_no, 'job', v_key,
                               'job_label', public.bodyshop_floor_job_label(v_key), 'floor_role', s.floor_role,
                               'first_job', v_step = 1, 'redo', coalesce(NEW.bs_floor_reopen_count, 0) > 0),
            'turn:' || NEW.id || ':' || v_step || ':' || coalesce(NEW.bs_floor_reopen_count, 0) || ':' || upper(btrim(s.employee_code)))
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS m = ROW_COUNT;
    n := n + m;
  END LOOP;
  IF n > 0 THEN PERFORM public.bodyshop_invoke_notify(); END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'floor your-turn alert: %', SQLERRM;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS zz_bodyshop_floor_your_turn ON public.bodyshop_assignments;
CREATE TRIGGER zz_bodyshop_floor_your_turn
  AFTER INSERT OR UPDATE ON public.bodyshop_assignments
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_floor_your_turn();

-- ── 4. App "Problem…": floor hold reasons ───────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_floor_report_problem(p_job_card_number text, p_role text, p_reason text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_role text := upper(btrim(coalesce(p_role, '')));
  v_reason text := lower(btrim(coalesce(p_reason, '')));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  r public.bodyshop_assignments;
  v_slot record;
  k public.bodyshop_repair_cards;
  v_err text;
  v_hold text;
  v_label text;
  v_me text := upper(btrim(coalesce(public.my_employee_code(), '')));
BEGIN
  v_label := CASE v_reason WHEN 'need_part' THEN 'Need a part' WHEN 'extra_damage' THEN 'Found extra damage'
    WHEN 'colour' THEN 'Colour not matching' WHEN 'booth' THEN 'Booth not free' WHEN 'other' THEN 'Other' END;
  IF v_label IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Choose what the problem is.'); END IF;
  IF v_reason = 'other' AND length(coalesce(v_note, '')) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Write what the problem is.');
  END IF;
  SELECT * INTO v_slot FROM public.bodyshop_floor_my_slot(p_job_card_number, v_role);
  r := v_slot.o_row;
  v_err := v_slot.o_error;
  IF v_err IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', v_err); END IF;

  SELECT * INTO k FROM public.bodyshop_repair_cards c
   WHERE c.id = r.repair_card_id OR (r.repair_card_id IS NULL AND upper(btrim(c.job_card_no)) = upper(btrim(r.job_card_number)))
   ORDER BY c.id DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found for this job.'); END IF;
  IF k.overall_status <> 'active' THEN RETURN jsonb_build_object('ok', false, 'error', 'This repair is not active.'); END IF;

  -- floor hold reasons (DBL-0210): booth → paint_booth, colour → colour_mismatch
  v_hold := CASE v_reason WHEN 'need_part' THEN 'parts' WHEN 'booth' THEN 'paint_booth'
                          WHEN 'colour' THEN 'colour_mismatch' ELSE 'other' END;
  UPDATE public.bodyshop_repair_cards
     SET hold_reason_code = v_hold,
         hold_started_at = CASE WHEN k.hold_reason_code IS DISTINCT FROM v_hold THEN now() ELSE hold_started_at END,
         hold_note = left(v_label || coalesce(': ' || v_note, '') || ' (' || public.bodyshop_floor_role_label(v_role) || ')', 500)
   WHERE id = k.id;

  INSERT INTO public.bodyshop_floor_role_events (assignment_id, repair_card_id, job_card_number, floor_role, employee_code, event, reason_code, note)
  VALUES (r.id, k.id, r.job_card_number, v_role, v_me, 'problem', v_reason, v_note);

  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (k.id, k.step, CASE WHEN v_reason = 'extra_damage' THEN 'extra_damage' ELSE 'on_hold' END,
          jsonb_build_object('reason', v_hold, 'problem', v_reason, 'problem_label', v_label, 'note', v_note,
                             'floor_role', v_role, 'employee_code', v_me, 'reg_number', k.reg_number, 'job_card_no', k.job_card_no),
          auth.uid());
  RETURN jsonb_build_object('ok', true, 'hold_reason_code', v_hold);
END $$;

-- ── 5. Manager control: floor exceptions in a period (manager only) ─────────────
CREATE OR REPLACE FUNCTION public.bodyshop_floor_exceptions(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (at timestamptz, repair_card_id integer, reg_number text, job_card_no text, reason text, by_code text, by_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT h.created_at, h.repair_card_id, k.reg_number, k.job_card_no, h.detail->>'reason', h.actor_code,
         (SELECT e.employee_name FROM public.employee_master e
           WHERE upper(btrim(e.employee_code)) = upper(btrim(h.actor_code)) ORDER BY e.is_active DESC NULLS LAST LIMIT 1)
    FROM public.bodyshop_floor_history h
    LEFT JOIN public.bodyshop_repair_cards k ON k.id = h.repair_card_id
   WHERE public.bodyshop_is_step_manager()
     AND coalesce((h.detail->>'exception')::boolean, false)
     AND h.created_at >= p_from AND h.created_at < p_to
   ORDER BY h.created_at DESC $$;

-- ── 6. Grants ──────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.bodyshop_alert_recipients(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_alert_recipients(text) TO service_role;
REVOKE ALL ON FUNCTION public.bodyshop_queue_floor_alerts(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_queue_floor_alerts(timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.bodyshop_automation_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_automation_tick() TO service_role;
REVOKE ALL ON FUNCTION public.trg_bodyshop_floor_your_turn() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_floor_report_problem(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_report_problem(text, text, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_exceptions(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_exceptions(timestamptz, timestamptz) TO authenticated, service_role;

COMMIT;
