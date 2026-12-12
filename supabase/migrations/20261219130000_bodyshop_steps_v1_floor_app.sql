-- DBL-0207 · Bodyshop Repair Tracker redesign, phase 6: floor staff app ("My jobs today").
-- Needs 20261219100000_bodyshop_steps_v1_schema.sql (DBL-0204).
-- NOT APPLIED — the owner applies migrations by hand.
--
-- Floor staff usually cannot read repair cards, so these functions are SECURITY DEFINER and
-- only ever act on assignment slots that carry the caller's own employee code (admins: any).
--   bodyshop_my_floor_jobs()                        my active jobs, whose turn it is, car facts
--   bodyshop_floor_start_role(jc, role)             "Start": slot → work_inprocess, start time logged
--   bodyshop_floor_report_problem(jc, role, reason, note)
--                                                   "Problem…": car on hold + alert to the whole team
-- "Done" stays on the existing complete_bodyshop_floor_work_role (photos are asked for in the app).
-- New table bodyshop_floor_role_events keeps the start / problem history (never deleted).

BEGIN;

CREATE TABLE IF NOT EXISTS public.bodyshop_floor_role_events (
  id bigserial PRIMARY KEY,
  assignment_id bigint NOT NULL,
  repair_card_id integer,
  job_card_number text NOT NULL,
  floor_role text NOT NULL CHECK (floor_role IN ('DENTOR','DENTOR_HELPER','PAINTER','PAINTER_HELPER','TECHNICIAN','RUBBING')),
  employee_code text,
  event text NOT NULL CHECK (event IN ('start','problem')),
  reason_code text,
  note text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bodyshop_floor_role_events_assignment_idx
  ON public.bodyshop_floor_role_events (assignment_id, floor_role, created_at DESC);

ALTER TABLE public.bodyshop_floor_role_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bodyshop_floor_role_events_select ON public.bodyshop_floor_role_events;
CREATE POLICY bodyshop_floor_role_events_select ON public.bodyshop_floor_role_events FOR SELECT TO authenticated
  USING (public.has_module_view('bodyshop_floor_work') OR public.has_module_view('bodyshop_repair'));
REVOKE ALL ON public.bodyshop_floor_role_events FROM anon;
GRANT SELECT ON public.bodyshop_floor_role_events TO authenticated;   -- writes only through the functions below

-- Pipeline position of a role (same order as _bodyshop_floor_pipeline_step_done).
CREATE OR REPLACE FUNCTION public.bodyshop_floor_role_pipeline_step(p_role text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE upper(btrim(coalesce(p_role, '')))
    WHEN 'DENTOR_HELPER' THEN 0 WHEN 'DENTOR' THEN 1 WHEN 'PAINTER_HELPER' THEN 2
    WHEN 'PAINTER' THEN 3 WHEN 'TECHNICIAN' THEN 4 WHEN 'RUBBING' THEN 5 END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_role_label(p_role text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE upper(btrim(coalesce(p_role, '')))
    WHEN 'DENTOR_HELPER' THEN 'Denter helper' WHEN 'DENTOR' THEN 'Denter' WHEN 'PAINTER_HELPER' THEN 'Painter helper'
    WHEN 'PAINTER' THEN 'Painter' WHEN 'TECHNICIAN' THEN 'Technician' WHEN 'RUBBING' THEN 'Rubbing' END $$;

-- One row per (assignment, role) slot with its code / status / times.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_slots(ba public.bodyshop_assignments)
RETURNS TABLE (floor_role text, step integer, employee_code text, employee_name text, work_status text, in_ts timestamptz, out_ts timestamptz)
LANGUAGE sql IMMUTABLE AS $$
  SELECT x.r, public.bodyshop_floor_role_pipeline_step(x.r), upper(btrim(x.c)), x.n, lower(btrim(coalesce(x.s, ''))), x.i, x.o
    FROM (VALUES
      ('DENTOR_HELPER', ba.dentor_helper_employee_code, ba.dentor_helper_employee_name, ba.dentor_helper_work_status, ba.dentor_helper_in_ts, ba.dentor_helper_out_ts),
      ('DENTOR', ba.dentor_employee_code, ba.dentor_employee_name, ba.dentor_work_status, ba.dentor_in_ts, ba.dentor_out_ts),
      ('PAINTER_HELPER', ba.painter_helper_employee_code, ba.painter_helper_employee_name, ba.painter_helper_work_status, ba.painter_helper_in_ts, ba.painter_helper_out_ts),
      ('PAINTER', ba.painter_employee_code, ba.painter_employee_name, ba.painter_work_status, ba.painter_in_ts, ba.painter_out_ts),
      ('TECHNICIAN', ba.technician_employee_code, ba.technician_employee_name, ba.technician_work_status, ba.technician_in_ts, ba.technician_out_ts),
      ('RUBBING', ba.rubbing_employee_code, ba.rubbing_employee_name, ba.rubbing_work_status, ba.rubbing_in_ts, ba.rubbing_out_ts)
    ) x(r, c, n, s, i, o) $$;

-- First unfinished pipeline step (0–5), NULL when all floor work is done.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_active_step(ba public.bodyshop_assignments)
RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT min(s.step) FROM public.bodyshop_floor_slots(ba) s
   WHERE public._bodyshop_floor_role_slot_active(s.employee_code)
     AND s.work_status NOT IN ('completed', 'not_required') $$;

-- ── My jobs ──────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_my_floor_jobs()
RETURNS TABLE (
  assignment_id bigint,
  repair_card_id integer,
  job_card_number text,
  floor_role text,
  role_label text,
  state text,               -- ready | in_progress | waiting | done
  waiting_for text,         -- role label of the job before mine, when waiting
  waiting_for_name text,
  started_at timestamptz,
  assigned_at timestamptz,
  done_at timestamptz,
  reg_number text,
  customer_name text,
  payment_type text,
  bodyshop_floor text,
  step smallint,
  step_status text,
  hold_reason_code text,
  hold_note text,
  promised_delivery_at timestamptz
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_column
DECLARE
  v_me text := upper(btrim(coalesce(public.my_employee_code(), '')));
BEGIN
  IF v_me = '' OR NOT (public.has_module_view('bodyshop_floor_work') OR public.is_admin()) THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH a AS (
    SELECT ba AS r, public.bodyshop_floor_active_step(ba) AS active_step
      FROM public.bodyshop_assignments ba
     WHERE ba.is_active AND ba.bs_floor_completed_at IS NULL
  ), mine AS (
    SELECT a.r, (a.r).id AS aid, (a.r).repair_card_id AS card_id, (a.r).job_card_number AS jc, a.active_step,
           s.floor_role AS my_role, s.step AS my_step, s.work_status AS my_status, s.in_ts AS my_in, s.out_ts AS my_out
      FROM a CROSS JOIN LATERAL public.bodyshop_floor_slots(a.r) s
     WHERE s.employee_code = v_me
  )
  SELECT m.aid, coalesce(m.card_id, c.id), m.jc, m.my_role, public.bodyshop_floor_role_label(m.my_role),
         CASE WHEN m.my_status IN ('completed', 'not_required') THEN 'done'
              WHEN m.active_step IS NOT NULL AND m.my_step > m.active_step THEN 'waiting'
              WHEN m.my_status = 'work_inprocess' OR ev.created_at IS NOT NULL THEN 'in_progress'
              ELSE 'ready' END,
         CASE WHEN m.my_status NOT IN ('completed', 'not_required') AND m.my_step > m.active_step THEN public.bodyshop_floor_role_label(w.floor_role) END,
         CASE WHEN m.my_status NOT IN ('completed', 'not_required') AND m.my_step > m.active_step THEN w.employee_name END,
         ev.created_at, m.my_in, m.my_out,
         c.reg_number, c.customer_name, c.payment_type, c.bodyshop_floor, c.step, c.step_status, c.hold_reason_code, c.hold_note,
         c.promised_delivery_at
    FROM mine m
    LEFT JOIN LATERAL (
      SELECT k.* FROM public.bodyshop_repair_cards k
       WHERE k.id = m.card_id
          OR (m.card_id IS NULL AND upper(btrim(k.job_card_no)) = upper(btrim(m.jc)) AND k.overall_status = 'active')
       ORDER BY k.id DESC LIMIT 1
    ) c ON true
    LEFT JOIN LATERAL (
      SELECT s.floor_role, s.employee_name FROM public.bodyshop_floor_slots(m.r) s WHERE s.step = m.active_step
    ) w ON true
    LEFT JOIN LATERAL (
      SELECT e.created_at FROM public.bodyshop_floor_role_events e
       WHERE e.assignment_id = m.aid AND e.floor_role = m.my_role AND e.event = 'start'
       ORDER BY e.created_at DESC LIMIT 1
    ) ev ON true
   WHERE m.my_status NOT IN ('completed', 'not_required')
      OR m.my_out >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'   -- done today
   ORDER BY (m.my_status IN ('completed', 'not_required')), (c.step_status = 'overdue') DESC NULLS LAST,
            (c.step_status = 'due_soon') DESC NULLS LAST, m.my_step, m.aid;
END $$;

-- Finds the caller's active slot; raises a friendly error text in o_error.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_my_slot(p_job_card_number text, p_role text,
  OUT o_row public.bodyshop_assignments, OUT o_error text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_me text := upper(btrim(coalesce(public.my_employee_code(), '')));
  v_role text := upper(btrim(coalesce(p_role, '')));
  v_code text;
BEGIN
  IF public.bodyshop_floor_role_pipeline_step(v_role) IS NULL THEN o_error := 'Unknown floor role.'; RETURN; END IF;
  IF NOT public.has_module_modify('bodyshop_floor_work') AND NOT public.is_admin() THEN
    o_error := 'You do not have permission to update floor work.'; RETURN;
  END IF;
  SELECT ba.* INTO o_row FROM public.bodyshop_assignments ba
   WHERE ba.is_active AND upper(btrim(ba.job_card_number)) = upper(btrim(coalesce(p_job_card_number, '')))
     AND EXISTS (SELECT 1 FROM public.bodyshop_floor_slots(ba) s WHERE s.floor_role = v_role AND (s.employee_code = v_me OR public.is_admin()))
   ORDER BY ba.id DESC LIMIT 1;
  IF o_row.id IS NULL THEN o_error := 'This job is not assigned to you.'; RETURN; END IF;
  IF o_row.bs_floor_completed_at IS NOT NULL THEN o_error := 'Floor work on this car is already finished.'; RETURN; END IF;
  SELECT s.employee_code INTO v_code FROM public.bodyshop_floor_slots(o_row) s WHERE s.floor_role = v_role;
  IF NOT public._bodyshop_floor_role_slot_active(v_code) THEN o_error := 'This job is marked not needed.'; END IF;
END $$;

-- ── Start ────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_floor_start_role(p_job_card_number text, p_role text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_role text := upper(btrim(coalesce(p_role, '')));
  r public.bodyshop_assignments;
  v_slot record;
  v_err text;
  v_status text;
  v_active integer;
  v_wait text;
  v_card integer;
BEGIN
  SELECT * INTO v_slot FROM public.bodyshop_floor_my_slot(p_job_card_number, v_role);
  r := v_slot.o_row;
  v_err := v_slot.o_error;
  IF v_err IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', v_err); END IF;
  SELECT s.work_status INTO v_status FROM public.bodyshop_floor_slots(r) s WHERE s.floor_role = v_role;
  IF v_status IN ('completed', 'not_required') THEN RETURN jsonb_build_object('ok', false, 'error', 'This job is already done.'); END IF;
  v_active := public.bodyshop_floor_active_step(r);
  IF v_active IS NOT NULL AND public.bodyshop_floor_role_pipeline_step(v_role) > v_active THEN
    SELECT public.bodyshop_floor_role_label(s.floor_role) INTO v_wait FROM public.bodyshop_floor_slots(r) s WHERE s.step = v_active;
    RETURN jsonb_build_object('ok', false, 'error', 'Wait for the ' || lower(coalesce(v_wait, 'previous job')) || ' to finish first.');
  END IF;

  UPDATE public.bodyshop_assignments SET
    dentor_helper_work_status = CASE WHEN v_role = 'DENTOR_HELPER' THEN 'work_inprocess' ELSE dentor_helper_work_status END,
    dentor_work_status = CASE WHEN v_role = 'DENTOR' THEN 'work_inprocess' ELSE dentor_work_status END,
    painter_helper_work_status = CASE WHEN v_role = 'PAINTER_HELPER' THEN 'work_inprocess' ELSE painter_helper_work_status END,
    painter_work_status = CASE WHEN v_role = 'PAINTER' THEN 'work_inprocess' ELSE painter_work_status END,
    technician_work_status = CASE WHEN v_role = 'TECHNICIAN' THEN 'work_inprocess' ELSE technician_work_status END,
    rubbing_work_status = CASE WHEN v_role = 'RUBBING' THEN 'work_inprocess' ELSE rubbing_work_status END
  WHERE id = r.id;

  SELECT k.id INTO v_card FROM public.bodyshop_repair_cards k
   WHERE k.id = r.repair_card_id OR (r.repair_card_id IS NULL AND upper(btrim(k.job_card_no)) = upper(btrim(r.job_card_number)))
   ORDER BY k.id DESC LIMIT 1;
  INSERT INTO public.bodyshop_floor_role_events (assignment_id, repair_card_id, job_card_number, floor_role, employee_code, event)
  VALUES (r.id, v_card, r.job_card_number, v_role, upper(btrim(coalesce(public.my_employee_code(), ''))), 'start');
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── Problem… ─────────────────────────────────────────────────────────────────
-- need_part → hold "parts"; extra_damage / colour / booth / other → hold "other" with the reason as note.
-- Every problem queues an alert to the whole bodyshop team (extra damage as its own alert type).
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

  v_hold := CASE WHEN v_reason = 'need_part' THEN 'parts' ELSE 'other' END;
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

REVOKE ALL ON FUNCTION public.bodyshop_my_floor_jobs() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_floor_start_role(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_floor_report_problem(text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_floor_my_slot(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_floor_slots(public.bodyshop_assignments) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_floor_active_step(public.bodyshop_assignments) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_my_floor_jobs() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_start_role(text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_report_problem(text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_my_slot(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_slots(public.bodyshop_assignments) TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_active_step(public.bodyshop_assignments) TO service_role;

COMMIT;
