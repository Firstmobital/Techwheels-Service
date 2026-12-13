-- =============================================================================
-- Bodyshop Floor v2 — Step 5 "Repair on the floor" (DBL-0210).
--
-- Applied to production 2026-12-13 (bodyshop_floor_v2_DBL_0210), after the steps-v1 migrations (20261219*).
-- Local test: supabase/tests/bodyshop_steps/README.md (20_floor.test.sql)
-- Dry run (read-only; needs this migration, so use a local copy or branch database): supabase/reports/bodyshop_floor_v2_dryrun.sql
--
-- What this does
--   * Floor work is a fixed sequence of jobs, mapped onto the existing role columns of
--     bodyshop_assignments (nothing is renamed or removed):
--       0 Assign a team      Floor Incharge (supervisor_*)
--       1 Denting            Denter + Denter helper   (dentor_*, dentor_helper_*)  — work together
--       2 Painting           Painter + Painter helper (painter_*, painter_helper_*) — work together
--       3 Rubbing & polish   Rubbing (rubbing_*)
--       4 Fitting & electr.  Technician (technician_*)
--       6 Quality check      Floor Incharge, one check (pass / fail + defect)
--     EDP (edp_*) is shown as a tag; it does not block the quality check.
--   * A job can be finished only when every earlier job is Done or Not needed. This is now
--     enforced in the database for every writer (web, app, RPC), replacing the old
--     helper-before-primary order (Denter helper → Denter → … → Technician → Rubbing).
--   * "Not needed" needs a reason (bodyshop_floor_job_notes).
--   * One status function: bodyshop_floor_status_of(card, assignment) → current job, every job's
--     status and clock, Step 5 status, hold, board column. bodyshop_floor_board() returns it for
--     every car on the floor; the board, tiles, team load, export and app all read it.
--   * "On the floor" = active card at step 5 whose floor work is not finished, plus cars that
--     finished it today (shown in "Ready for re-inspection" until the end of the day).
--   * Limits (working minutes) and load thresholds in bodyshop_step_config (Settings, manager only).
--   * History of every floor change (bodyshop_floor_history), with how it was made (app / edited / system).
--   * Quality check (bodyshop_floor_qc): pass → floor done, card QC pass (car moves to step 6);
--     fail → defect, back to that job, counted as reopened. The old per-role QC table is still filled.
--   * Holds: floor reasons paint_booth and colour_mismatch added.
--   * Exception "floor done without all jobs": manager only, reason required, logged.
--
-- Not touched: Accounts, settlements, old stage numbers (still written by the existing triggers).
-- Rollback: drop the functions/triggers/tables created below and the two config columns; restore
-- complete_bodyshop_floor_work_role / bodyshop_floor_role_pipeline_step / bodyshop_my_floor_jobs from
-- 20261209160000 and 20261219130000; restore the hold check from 20261205140000.
-- =============================================================================

BEGIN;

-- ── 1. Settings ──────────────────────────────────────────────────────────────
ALTER TABLE public.bodyshop_step_config
  ADD COLUMN IF NOT EXISTS floor_limits jsonb NOT NULL DEFAULT
    '{"assign":240,"denting":{"minor":240,"medium":480,"major":960},"painting":{"minor":360,"medium":600,"major":1200},"rubbing":180,"fitting":240,"edp":120,"qc":120}'::jsonb,
  ADD COLUMN IF NOT EXISTS floor_load jsonb NOT NULL DEFAULT
    '{"full_waiting":2,"overloaded_cars":5}'::jsonb;

COMMENT ON COLUMN public.bodyshop_step_config.floor_limits IS
  'Step 5 job limits in WORKING minutes. denting/painting by damage size (minor/medium/major).';
COMMENT ON COLUMN public.bodyshop_step_config.floor_load IS
  'Team load labels: Full = one job running and >= full_waiting waiting; Overloaded = >= overloaded_cars cars given.';

-- ── 2. Hold reasons: floor reasons ───────────────────────────────────────────
ALTER TABLE public.bodyshop_repair_cards DROP CONSTRAINT IF EXISTS bodyshop_repair_cards_hold_reason_code_chk;
ALTER TABLE public.bodyshop_repair_cards ADD CONSTRAINT bodyshop_repair_cards_hold_reason_code_chk
  CHECK (hold_reason_code IS NULL OR hold_reason_code IN
    ('parts','insurance_approval','customer_approval','surveyor','payment','paint_booth','colour_mismatch','other'));

-- ── 3. Tables ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bodyshop_floor_job_notes (
  id bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  job_key text NOT NULL CHECK (job_key IN ('denting','painting','rubbing','fitting','edp')),
  not_needed_reason text,
  set_by uuid DEFAULT auth.uid(),
  set_by_code text,
  set_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repair_card_id, job_key)
);

CREATE TABLE IF NOT EXISTS public.bodyshop_floor_qc_checks (
  id bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  assignment_id bigint,
  result text NOT NULL CHECK (result IN ('pass','fail')),
  defect_type text CHECK (defect_type IS NULL OR defect_type IN
    ('colour_mismatch','dust','orange_peel','runs_sags','denting_finish','fitting_gap','other')),
  back_to_job text CHECK (back_to_job IS NULL OR back_to_job IN ('denting','painting','rubbing','fitting')),
  note text,
  checked_by uuid DEFAULT auth.uid(),
  checked_by_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (result = 'pass' OR (defect_type IS NOT NULL AND back_to_job IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS bodyshop_floor_qc_checks_card_idx ON public.bodyshop_floor_qc_checks (repair_card_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.bodyshop_floor_history (
  id bigserial PRIMARY KEY,
  repair_card_id integer,
  assignment_id bigint,
  job_card_number text,
  job_key text,
  what text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  source text NOT NULL DEFAULT 'edited' CHECK (source IN ('app','edited','system')),
  actor uuid DEFAULT auth.uid(),
  actor_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bodyshop_floor_history_card_idx ON public.bodyshop_floor_history (repair_card_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bodyshop_floor_history_jc_idx ON public.bodyshop_floor_history (upper(btrim(job_card_number)), created_at DESC);

-- Who may see / change the floor.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_can_view()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.is_admin() OR public.has_module_view('bodyshop_floor') OR public.has_module_view('bodyshop_floor_work')
      OR public.has_module_view('bodyshop_repair') $$;
CREATE OR REPLACE FUNCTION public.bodyshop_floor_can_edit()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.is_admin() OR public.has_module_modify('bodyshop_floor') OR public.has_module_modify('bodyshop_floor_work')
      OR public.has_module_modify('bodyshop_repair') $$;

ALTER TABLE public.bodyshop_floor_job_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_floor_qc_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_floor_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bodyshop_floor_job_notes_select ON public.bodyshop_floor_job_notes;
CREATE POLICY bodyshop_floor_job_notes_select ON public.bodyshop_floor_job_notes FOR SELECT TO authenticated
  USING (public.bodyshop_floor_can_view());
DROP POLICY IF EXISTS bodyshop_floor_qc_checks_select ON public.bodyshop_floor_qc_checks;
CREATE POLICY bodyshop_floor_qc_checks_select ON public.bodyshop_floor_qc_checks FOR SELECT TO authenticated
  USING (public.bodyshop_floor_can_view());
DROP POLICY IF EXISTS bodyshop_floor_history_select ON public.bodyshop_floor_history;
CREATE POLICY bodyshop_floor_history_select ON public.bodyshop_floor_history FOR SELECT TO authenticated
  USING (public.bodyshop_floor_can_view());
REVOKE ALL ON public.bodyshop_floor_job_notes, public.bodyshop_floor_qc_checks, public.bodyshop_floor_history FROM anon;
GRANT SELECT ON public.bodyshop_floor_job_notes, public.bodyshop_floor_qc_checks, public.bodyshop_floor_history TO authenticated;
-- writes only through the functions below

-- ── 4. Job order ─────────────────────────────────────────────────────────────
-- Role → job number. Helper and main worker share a job and work together.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_role_pipeline_step(p_role text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE upper(btrim(coalesce(p_role, '')))
    WHEN 'DENTOR_HELPER' THEN 1 WHEN 'DENTOR' THEN 1
    WHEN 'PAINTER_HELPER' THEN 2 WHEN 'PAINTER' THEN 2
    WHEN 'RUBBING' THEN 3 WHEN 'TECHNICIAN' THEN 4 END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_job_key(p_job integer)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_job WHEN 0 THEN 'assign' WHEN 1 THEN 'denting' WHEN 2 THEN 'painting'
    WHEN 3 THEN 'rubbing' WHEN 4 THEN 'fitting' WHEN 5 THEN 'edp' WHEN 6 THEN 'qc' END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_job_label(p_key text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_key WHEN 'assign' THEN 'Assign a team' WHEN 'denting' THEN 'Denting' WHEN 'painting' THEN 'Painting'
    WHEN 'rubbing' THEN 'Rubbing & polish' WHEN 'fitting' THEN 'Fitting & electrical'
    WHEN 'edp' THEN 'EDP (estimate update)' WHEN 'qc' THEN 'Quality check' END $$;

-- Blocks "completed" on a role while an earlier job is still open (any writer).
CREATE OR REPLACE FUNCTION public.trg_bodyshop_floor_job_order()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE
  s record;
  v_block record;
BEGIN
  FOR s IN SELECT * FROM public.bodyshop_floor_slots(NEW) LOOP
    CONTINUE WHEN s.work_status <> 'completed';
    IF TG_OP = 'UPDATE' THEN
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.bodyshop_floor_slots(OLD) o
                             WHERE o.floor_role = s.floor_role AND o.work_status = 'completed');
    END IF;
    SELECT b.* INTO v_block FROM public.bodyshop_floor_slots(NEW) b
     WHERE b.step < s.step AND public._bodyshop_floor_role_slot_active(b.employee_code)
       AND b.work_status NOT IN ('completed', 'not_required')
     ORDER BY b.step LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION '% can''t be finished before %: finish % first.',
        public.bodyshop_floor_role_label(s.floor_role),
        lower(public.bodyshop_floor_job_label(public.bodyshop_floor_job_key(v_block.step))),
        lower(public.bodyshop_floor_job_label(public.bodyshop_floor_job_key(v_block.step)))
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS zz_bodyshop_floor_job_order ON public.bodyshop_assignments;
CREATE TRIGGER zz_bodyshop_floor_job_order
  BEFORE INSERT OR UPDATE ON public.bodyshop_assignments
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_floor_job_order();

-- Worker "Done" from the Floor Work app: same RPC, new order (the job before must be finished).
CREATE OR REPLACE FUNCTION public.complete_bodyshop_floor_work_role(
  p_job_card_number text,
  p_floor_role text,
  p_actor_email text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_jc text := upper(trim(p_job_card_number));
  v_role text := upper(trim(p_floor_role));
  v_row public.bodyshop_assignments%ROWTYPE;
  v_me text := upper(trim(public.my_employee_code()));
  v_active int;
  v_code text;
  v_actor text := nullif(trim(p_actor_email), '');
BEGIN
  IF v_jc = '' OR v_role = '' THEN
    RETURN jsonb_build_object('error', 'Job card and role are required');
  END IF;
  IF v_role NOT IN ('DENTOR','DENTOR_HELPER','PAINTER','PAINTER_HELPER','TECHNICIAN','RUBBING') THEN
    RETURN jsonb_build_object('error', 'Invalid floor role');
  END IF;
  IF NOT public.has_module_modify('bodyshop_floor_work') THEN
    RETURN jsonb_build_object('error', 'Floor Work modify permission required');
  END IF;

  SELECT ba.* INTO v_row FROM public.bodyshop_assignments ba
   WHERE upper(trim(ba.job_card_number)) = v_jc AND ba.is_active = true
   ORDER BY (SELECT CASE WHEN public._bodyshop_floor_role_slot_active(s.employee_code) THEN 1 ELSE 0 END
               FROM public.bodyshop_floor_slots(ba) s WHERE s.floor_role = v_role) DESC NULLS LAST,
            ba.id DESC
   LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Active assignment not found'); END IF;
  IF NOT public.dealer_code_in_scope(v_row.dealer_code) THEN
    RETURN jsonb_build_object('error', 'Dealer scope denied');
  END IF;
  IF v_row.bs_floor_completed_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'Bodyshop floor already completed for this vehicle');
  END IF;

  SELECT s.employee_code INTO v_code FROM public.bodyshop_floor_slots(v_row) s WHERE s.floor_role = v_role;
  IF v_code IS DISTINCT FROM v_me AND NOT public.is_admin() THEN
    RETURN jsonb_build_object('error', 'You are not assigned to this role slot');
  END IF;

  v_active := public.bodyshop_floor_active_step(v_row);
  IF v_active IS NULL THEN
    RETURN jsonb_build_object('error', 'No active pipeline step for this vehicle');
  END IF;
  IF public.bodyshop_floor_role_pipeline_step(v_role) <> v_active THEN
    RETURN jsonb_build_object('error', 'This role is not active on the pipeline yet');
  END IF;

  PERFORM set_config('bodyshop.floor_source', 'app', true);
  UPDATE public.bodyshop_assignments
  SET
    dentor_work_status = CASE WHEN v_role = 'DENTOR' THEN 'completed' ELSE dentor_work_status END,
    dentor_out_ts = CASE WHEN v_role = 'DENTOR' THEN COALESCE(dentor_out_ts, now()) ELSE dentor_out_ts END,
    dentor_completed_by = CASE WHEN v_role = 'DENTOR' THEN v_actor ELSE dentor_completed_by END,
    dentor_helper_work_status = CASE WHEN v_role = 'DENTOR_HELPER' THEN 'completed' ELSE dentor_helper_work_status END,
    dentor_helper_out_ts = CASE WHEN v_role = 'DENTOR_HELPER' THEN COALESCE(dentor_helper_out_ts, now()) ELSE dentor_helper_out_ts END,
    dentor_helper_completed_by = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_actor ELSE dentor_helper_completed_by END,
    painter_work_status = CASE WHEN v_role = 'PAINTER' THEN 'completed' ELSE painter_work_status END,
    painter_out_ts = CASE WHEN v_role = 'PAINTER' THEN COALESCE(painter_out_ts, now()) ELSE painter_out_ts END,
    painter_completed_by = CASE WHEN v_role = 'PAINTER' THEN v_actor ELSE painter_completed_by END,
    painter_helper_work_status = CASE WHEN v_role = 'PAINTER_HELPER' THEN 'completed' ELSE painter_helper_work_status END,
    painter_helper_out_ts = CASE WHEN v_role = 'PAINTER_HELPER' THEN COALESCE(painter_helper_out_ts, now()) ELSE painter_helper_out_ts END,
    painter_helper_completed_by = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_actor ELSE painter_helper_completed_by END,
    technician_work_status = CASE WHEN v_role = 'TECHNICIAN' THEN 'completed' ELSE technician_work_status END,
    technician_out_ts = CASE WHEN v_role = 'TECHNICIAN' THEN COALESCE(technician_out_ts, now()) ELSE technician_out_ts END,
    technician_completed_by = CASE WHEN v_role = 'TECHNICIAN' THEN v_actor ELSE technician_completed_by END,
    rubbing_work_status = CASE WHEN v_role = 'RUBBING' THEN 'completed' ELSE rubbing_work_status END,
    rubbing_out_ts = CASE WHEN v_role = 'RUBBING' THEN COALESCE(rubbing_out_ts, now()) ELSE rubbing_out_ts END,
    rubbing_completed_by = CASE WHEN v_role = 'RUBBING' THEN v_actor ELSE rubbing_completed_by END
  WHERE id = v_row.id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- My jobs: same as phase 6 (same columns and wording), but the "waiting for" lookup picks one
-- person, the main worker first (helper and main worker now share a job number).
CREATE OR REPLACE FUNCTION public.bodyshop_my_floor_jobs()
RETURNS TABLE (
  assignment_id bigint, repair_card_id integer, job_card_number text, floor_role text, role_label text,
  state text, waiting_for text, waiting_for_name text, started_at timestamptz, assigned_at timestamptz,
  done_at timestamptz, reg_number text, customer_name text, payment_type text, bodyshop_floor text,
  step smallint, step_status text, hold_reason_code text, hold_note text, promised_delivery_at timestamptz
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
         CASE WHEN m.my_status NOT IN ('completed', 'not_required') AND m.my_step > m.active_step
              THEN public.bodyshop_floor_role_label(w.floor_role) END,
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
      SELECT s.floor_role, s.employee_name FROM public.bodyshop_floor_slots(m.r) s
       WHERE s.step = m.active_step AND public._bodyshop_floor_role_slot_active(s.employee_code)
         AND s.work_status NOT IN ('completed', 'not_required')
       ORDER BY (s.floor_role LIKE '%HELPER') LIMIT 1
    ) w ON true
    LEFT JOIN LATERAL (
      SELECT e.created_at FROM public.bodyshop_floor_role_events e
       WHERE e.assignment_id = m.aid AND e.floor_role = m.my_role AND e.event = 'start'
       ORDER BY e.created_at DESC LIMIT 1
    ) ev ON true
   WHERE m.my_status NOT IN ('completed', 'not_required')
      OR m.my_out >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
   ORDER BY (m.my_status IN ('completed', 'not_required')), (c.step_status = 'overdue') DESC NULLS LAST,
            (c.step_status = 'due_soon') DESC NULLS LAST, m.my_step, m.aid;
END $$;

-- Start (app): same as phase 6; the "wait for" name now picks the main worker of the open job.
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
    SELECT public.bodyshop_floor_role_label(s.floor_role) INTO v_wait FROM public.bodyshop_floor_slots(r) s
     WHERE s.step = v_active AND public._bodyshop_floor_role_slot_active(s.employee_code)
       AND s.work_status NOT IN ('completed', 'not_required')
     ORDER BY (s.floor_role LIKE '%HELPER') LIMIT 1;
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


-- ── 5. History of floor changes ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_floor_source()
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('bodyshop.floor_source', true), ''),
                  CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'edited' END) $$;

CREATE OR REPLACE FUNCTION public.trg_bodyshop_floor_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  n record;
  o record;
  v_src text := public.bodyshop_floor_source();
  v_me text := upper(btrim(coalesce(public.my_employee_code(), '')));
  v_label text;
  v_inc_old text;
BEGIN
  FOR n IN SELECT * FROM public.bodyshop_floor_slots(NEW) LOOP
    IF TG_OP = 'UPDATE' THEN
      SELECT * INTO o FROM public.bodyshop_floor_slots(OLD) x WHERE x.floor_role = n.floor_role;
    ELSE
      SELECT * INTO o FROM public.bodyshop_floor_slots(NEW) x WHERE false;   -- NULLs, same shape
    END IF;
    v_label := public.bodyshop_floor_role_label(n.floor_role);
    IF coalesce(n.employee_code, '') IS DISTINCT FROM coalesce(o.employee_code, '') THEN
      INSERT INTO public.bodyshop_floor_history (repair_card_id, assignment_id, job_card_number, job_key, what, detail, source, actor_code)
      VALUES (NEW.repair_card_id, NEW.id, NEW.job_card_number, public.bodyshop_floor_job_key(n.step),
              CASE WHEN upper(coalesce(n.employee_code, '')) = 'NOT_REQUIRED' THEN v_label || ' marked not needed'
                   WHEN coalesce(n.employee_code, '') = '' THEN v_label || ' removed'
                   WHEN coalesce(o.employee_code, '') = '' THEN v_label || ': ' || coalesce(n.employee_name, n.employee_code)
                   ELSE v_label || ' changed to ' || coalesce(n.employee_name, n.employee_code) END,
              jsonb_build_object('role', n.floor_role, 'from', o.employee_code, 'to', n.employee_code),
              v_src, nullif(v_me, ''));
    END IF;
    IF n.work_status IS DISTINCT FROM coalesce(o.work_status, '')
       AND n.work_status IN ('completed', 'work_inprocess', 'hold')
       AND upper(coalesce(n.employee_code, '')) <> 'NOT_REQUIRED' THEN
      INSERT INTO public.bodyshop_floor_history (repair_card_id, assignment_id, job_card_number, job_key, what, detail, source, actor_code)
      VALUES (NEW.repair_card_id, NEW.id, NEW.job_card_number, public.bodyshop_floor_job_key(n.step),
              v_label || CASE n.work_status WHEN 'completed' THEN ' done' WHEN 'hold' THEN ' on hold' ELSE ' in progress' END,
              jsonb_build_object('role', n.floor_role, 'from', o.work_status, 'to', n.work_status),
              v_src, nullif(v_me, ''));
    END IF;
  END LOOP;

  v_inc_old := CASE WHEN TG_OP = 'UPDATE' THEN OLD.supervisor_employee_code END;
  IF coalesce(NEW.supervisor_employee_code, '') IS DISTINCT FROM coalesce(v_inc_old, '') THEN
    INSERT INTO public.bodyshop_floor_history (repair_card_id, assignment_id, job_card_number, job_key, what, detail, source, actor_code)
    VALUES (NEW.repair_card_id, NEW.id, NEW.job_card_number, 'assign',
            'Floor incharge: ' || coalesce(NEW.supervisor_employee_name, NEW.supervisor_employee_code, 'removed'),
            jsonb_build_object('role', 'FLOOR_INCHARGE', 'from', v_inc_old, 'to', NEW.supervisor_employee_code),
            v_src, nullif(v_me, ''));
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.bs_floor_completed_at IS DISTINCT FROM OLD.bs_floor_completed_at THEN
    INSERT INTO public.bodyshop_floor_history (repair_card_id, assignment_id, job_card_number, job_key, what, source, actor_code)
    VALUES (NEW.repair_card_id, NEW.id, NEW.job_card_number, 'qc',
            CASE WHEN NEW.bs_floor_completed_at IS NULL THEN 'Floor reopened' ELSE 'Floor work finished' END,
            v_src, nullif(v_me, ''));
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS zz_bodyshop_floor_history ON public.bodyshop_assignments;
CREATE TRIGGER zz_bodyshop_floor_history
  AFTER INSERT OR UPDATE ON public.bodyshop_assignments
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_floor_history();

-- ── 6. The one status rule ───────────────────────────────────────────────────
-- Active assignment row of a card (same lookup as the floor pages: by card id, else by job card).
CREATE OR REPLACE FUNCTION public.bodyshop_floor_assignment_for(p_card public.bodyshop_repair_cards)
RETURNS public.bodyshop_assignments LANGUAGE sql STABLE AS $$
  SELECT ba.* FROM public.bodyshop_assignments ba
   WHERE ba.is_active
     AND (ba.repair_card_id = p_card.id
          OR (ba.repair_card_id IS NULL AND btrim(coalesce(p_card.job_card_no, '')) <> ''
              AND upper(btrim(ba.job_card_number)) = upper(btrim(p_card.job_card_no))))
   ORDER BY (ba.repair_card_id = p_card.id) DESC NULLS LAST, ba.id DESC
   LIMIT 1 $$;

-- Start of the day in the shop's time zone.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_day_start(p_now timestamptz DEFAULT now())
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT date_trunc('day', p_now AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' $$;

-- Status of one car's floor work. Pure read; every screen uses this.
--  jobs[].status: not_assigned | waiting | in_progress | done | not_needed | on_hold
--  jobs[].timing: on_time | due_soon | overdue (NULL when the job has not started)
--  column: waiting_team | denting | painting | rubbing | fitting | qc | ready_ri
CREATE OR REPLACE FUNCTION public.bodyshop_floor_status_of(
  p_card public.bodyshop_repair_cards,
  p_ba public.bodyshop_assignments,
  p_now timestamptz DEFAULT now()
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  v_sev text := CASE WHEN p_card.damage_severity = 'total_loss' THEN 'major' ELSE p_card.damage_severity END;
  v_size text;
  v_has_ba boolean := p_ba.id IS NOT NULL;
  v_arrived timestamptz;
  v_aa_req boolean;
  v_aa_done boolean;
  v_waiting_aa boolean;
  v_hold boolean;
  v_qc_done boolean;
  v_left_at timestamptz;
  v_jobs jsonb := '[]'::jsonb;
  v_job jsonb;
  v_current text;
  v_prev_end timestamptz;
  v_k integer;
  v_key text;
  v_primary text;
  v_helper text;
  p record;
  h record;
  v_status text;
  v_start timestamptz;
  v_end timestamptz;
  v_limit integer;
  v_used integer;
  v_timing text;
  v_note record;
  v_workers integer := 0;
  v_not_needed integer := 0;
  v_to_assign integer := 0;
  v_all_work_done boolean := true;
  v_inc_ok boolean := public._bodyshop_floor_role_slot_active(p_ba.supervisor_employee_code);
  v_first_work text;
  v_first_work_assigned boolean;
  v_assign_done boolean;
  v_column text;
  v_extra jsonb;
  v_qc_last record;
  v_edp jsonb;
  v_step5 record;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  v_size := coalesce(v_sev, 'medium');
  v_arrived := coalesce(CASE WHEN p_card.step = 5 THEN p_card.step_started_at END,
                        p_card.bodyshop_floor_since_at, p_ba.assigned_at, p_card.received_at, p_card.created_at);
  SELECT a.requested, a.done INTO v_aa_req, v_aa_done FROM public.bodyshop_v2_aa_state(p_card) a;
  v_waiting_aa := coalesce(v_aa_req, false) AND NOT coalesce(v_aa_done, false);
  v_hold := p_card.hold_reason_code IS NOT NULL OR v_waiting_aa;
  v_qc_done := p_ba.bs_floor_completed_at IS NOT NULL OR lower(coalesce(p_card.qc_status, '')) = 'pass';
  v_left_at := CASE WHEN v_qc_done THEN coalesce(p_ba.bs_floor_completed_at, p_card.qc_passed_at, p_card.qc_checked_at) END;
  SELECT q.* INTO v_qc_last FROM public.bodyshop_floor_qc_checks q WHERE q.repair_card_id = p_card.id
   ORDER BY q.created_at DESC LIMIT 1;

  v_prev_end := v_arrived;

  -- jobs 1–4 (work)
  FOR v_k IN 1..4 LOOP
    v_key := public.bodyshop_floor_job_key(v_k);
    v_primary := CASE v_k WHEN 1 THEN 'DENTOR' WHEN 2 THEN 'PAINTER' WHEN 3 THEN 'RUBBING' ELSE 'TECHNICIAN' END;
    v_helper := CASE v_k WHEN 1 THEN 'DENTOR_HELPER' WHEN 2 THEN 'PAINTER_HELPER' END;
    SELECT * INTO p FROM public.bodyshop_floor_slots(p_ba) s WHERE s.floor_role = v_primary;
    -- no helper slot → a row of NULLs with the same shape
    SELECT * INTO h FROM public.bodyshop_floor_slots(p_ba) s WHERE s.floor_role = coalesce(v_helper, '-');
    SELECT n.* INTO v_note FROM public.bodyshop_floor_job_notes n WHERE n.repair_card_id = p_card.id AND n.job_key = v_key;

    IF (upper(coalesce(p.employee_code, '')) = 'NOT_REQUIRED' OR p.work_status = 'not_required')
       AND NOT (public._bodyshop_floor_role_slot_active(h.employee_code) AND coalesce(h.work_status, '') NOT IN ('completed', 'not_required')) THEN
      v_status := 'not_needed';
    ELSIF NOT public._bodyshop_floor_role_slot_active(p.employee_code) AND NOT public._bodyshop_floor_role_slot_active(h.employee_code) THEN
      v_status := 'not_assigned';
    ELSIF (NOT public._bodyshop_floor_role_slot_active(p.employee_code) OR p.work_status IN ('completed', 'not_required'))
          AND (NOT public._bodyshop_floor_role_slot_active(h.employee_code) OR h.work_status IN ('completed', 'not_required'))
          AND (public._bodyshop_floor_role_slot_active(p.employee_code) OR public._bodyshop_floor_role_slot_active(h.employee_code)) THEN
      v_status := 'done';
    ELSE
      v_status := 'assigned';   -- resolved below once the current job is known
    END IF;
    -- a finished car: open jobs are treated as done/not needed (floor closed by QC or exception)
    IF v_qc_done AND v_status IN ('not_assigned', 'assigned') THEN
      v_status := CASE WHEN v_status = 'assigned' THEN 'done' ELSE 'not_needed' END;
    END IF;

    v_start := NULL; v_end := NULL; v_used := NULL; v_timing := NULL;
    v_limit := CASE WHEN jsonb_typeof(c.floor_limits -> v_key) = 'object'
                    THEN (c.floor_limits -> v_key ->> v_size)::integer
                    ELSE (c.floor_limits ->> v_key)::integer END;

    IF v_status = 'done' THEN
      v_end := greatest(CASE WHEN public._bodyshop_floor_role_slot_active(p.employee_code) THEN p.out_ts END,
                        CASE WHEN public._bodyshop_floor_role_slot_active(h.employee_code) THEN h.out_ts END);
      v_start := least(v_prev_end, coalesce(v_end, v_prev_end));
    ELSIF v_status IN ('assigned', 'not_assigned') AND v_current IS NULL AND NOT v_qc_done THEN
      v_current := v_key;
      v_start := v_prev_end;
      v_status := CASE WHEN v_status = 'not_assigned' THEN 'not_assigned'
                       WHEN v_hold OR p.work_status = 'hold' OR h.work_status = 'hold' THEN 'on_hold'
                       ELSE 'in_progress' END;
    ELSIF v_status = 'assigned' THEN
      v_status := 'waiting';
    END IF;

    IF v_start IS NOT NULL THEN
      v_used := greatest(public.bodyshop_working_minutes(v_start, coalesce(v_end, p_now))
                         - CASE WHEN c.pause_on_hold THEN public.bodyshop_card_held_working_minutes(p_card.id, v_start, coalesce(v_end, p_now)) ELSE 0 END, 0);
      IF v_end IS NULL AND v_limit IS NOT NULL THEN
        v_timing := CASE WHEN v_used >= v_limit THEN 'overdue'
                         WHEN v_used * 100 >= v_limit * c.due_soon_pct THEN 'due_soon' ELSE 'on_time' END;
      END IF;
    END IF;
    IF v_status = 'done' THEN v_prev_end := coalesce(v_end, v_prev_end); END IF;

    IF v_status NOT IN ('done', 'not_needed') THEN v_all_work_done := false; END IF;
    IF v_status = 'not_needed' THEN v_not_needed := v_not_needed + 1; END IF;
    IF v_status = 'not_assigned' THEN v_to_assign := v_to_assign + 1; END IF;
    v_workers := v_workers
      + CASE WHEN public._bodyshop_floor_role_slot_active(p.employee_code) THEN 1 ELSE 0 END
      + CASE WHEN public._bodyshop_floor_role_slot_active(h.employee_code) THEN 1 ELSE 0 END;
    IF v_first_work IS NULL AND v_status <> 'not_needed' THEN
      v_first_work := v_key;
      v_first_work_assigned := v_status <> 'not_assigned';
    END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object('code', sa.employee_code, 'name', sa.employee_name, 'role', sa.support_role)), '[]'::jsonb)
      INTO v_extra
      FROM public.bodyshop_floor_support_assignments sa
     WHERE sa.is_active AND upper(btrim(sa.job_card_number)) = upper(btrim(coalesce(p_ba.job_card_number, p_card.job_card_no)))
       AND upper(sa.support_role) IN (v_primary, coalesce(v_helper, '-'));

    v_jobs := v_jobs || jsonb_build_array(jsonb_build_object(
      'key', v_key, 'n', v_k, 'label', public.bodyshop_floor_job_label(v_key), 'status', v_status,
      'worker', CASE WHEN public._bodyshop_floor_role_slot_active(p.employee_code)
                     THEN jsonb_build_object('role', v_primary, 'code', p.employee_code, 'name', p.employee_name, 'status', p.work_status, 'done_at', p.out_ts) END,
      'helper', CASE WHEN public._bodyshop_floor_role_slot_active(h.employee_code)
                     THEN jsonb_build_object('role', v_helper, 'code', h.employee_code, 'name', h.employee_name, 'status', h.work_status, 'done_at', h.out_ts) END,
      'has_helper', v_helper IS NOT NULL,
      'extra', v_extra,
      'not_needed_reason', CASE WHEN v_status = 'not_needed' THEN v_note.not_needed_reason END,
      'not_needed_by', CASE WHEN v_status = 'not_needed' THEN v_note.set_by_code END,
      'started_at', v_start, 'done_at', v_end, 'limit_minutes', v_limit, 'used_minutes', v_used, 'timing', v_timing));
  END LOOP;

  -- job 0: assign a team — incharge set and the first job that is needed has a worker
  v_assign_done := v_qc_done OR (v_inc_ok AND (v_first_work IS NULL OR v_first_work_assigned));
  v_start := v_arrived; v_end := NULL; v_used := NULL; v_timing := NULL;
  v_limit := (c.floor_limits ->> 'assign')::integer;
  IF v_assign_done THEN
    v_end := least(coalesce(greatest(p_ba.assigned_at, p_ba.supervisor_in_ts), v_arrived), p_now);
    v_end := greatest(v_end, v_arrived);
  END IF;
  v_used := greatest(public.bodyshop_working_minutes(v_start, coalesce(v_end, p_now))
                     - CASE WHEN c.pause_on_hold THEN public.bodyshop_card_held_working_minutes(p_card.id, v_start, coalesce(v_end, p_now)) ELSE 0 END, 0);
  IF NOT v_assign_done THEN
    v_timing := CASE WHEN v_used >= v_limit THEN 'overdue' WHEN v_used * 100 >= v_limit * c.due_soon_pct THEN 'due_soon' ELSE 'on_time' END;
  END IF;
  v_jobs := jsonb_build_array(jsonb_build_object(
    'key', 'assign', 'n', 0, 'label', public.bodyshop_floor_job_label('assign'),
    'status', CASE WHEN v_assign_done THEN 'done' WHEN v_inc_ok THEN 'in_progress' ELSE 'not_assigned' END,
    'worker', CASE WHEN v_inc_ok THEN jsonb_build_object('role', 'FLOOR_INCHARGE', 'code', upper(btrim(p_ba.supervisor_employee_code)),
                                                       'name', p_ba.supervisor_employee_name, 'status', p_ba.supervisor_work_status) END,
    'helper', NULL, 'has_helper', false, 'extra', '[]'::jsonb,
    'started_at', v_start, 'done_at', v_end, 'limit_minutes', v_limit, 'used_minutes', v_used, 'timing', v_timing)) || v_jobs;

  -- job 6: quality check (incharge), only once every work job is done / not needed
  v_start := NULL; v_end := NULL; v_used := NULL; v_timing := NULL;
  v_limit := (c.floor_limits ->> 'qc')::integer;
  IF v_all_work_done THEN
    v_start := v_prev_end;
    v_end := CASE WHEN v_qc_done THEN greatest(coalesce(v_left_at, v_prev_end), v_prev_end) END;
    v_used := greatest(public.bodyshop_working_minutes(v_start, coalesce(v_end, p_now))
                       - CASE WHEN c.pause_on_hold THEN public.bodyshop_card_held_working_minutes(p_card.id, v_start, coalesce(v_end, p_now)) ELSE 0 END, 0);
    IF NOT v_qc_done THEN
      v_timing := CASE WHEN v_used >= v_limit THEN 'overdue' WHEN v_used * 100 >= v_limit * c.due_soon_pct THEN 'due_soon' ELSE 'on_time' END;
    END IF;
  END IF;
  v_jobs := v_jobs || jsonb_build_array(jsonb_build_object(
    'key', 'qc', 'n', 6, 'label', public.bodyshop_floor_job_label('qc'),
    'status', CASE WHEN v_qc_done THEN 'done' WHEN NOT v_all_work_done THEN 'waiting'
                   WHEN v_hold THEN 'on_hold' WHEN NOT v_inc_ok THEN 'not_assigned' ELSE 'in_progress' END,
    'worker', CASE WHEN v_inc_ok THEN jsonb_build_object('role', 'FLOOR_INCHARGE', 'code', upper(btrim(p_ba.supervisor_employee_code)),
                                                       'name', p_ba.supervisor_employee_name) END,
    'helper', NULL, 'has_helper', false, 'extra', '[]'::jsonb,
    'last_check', CASE WHEN v_qc_last.id IS NOT NULL THEN jsonb_build_object('result', v_qc_last.result, 'defect', v_qc_last.defect_type,
                       'back_to', v_qc_last.back_to_job, 'note', v_qc_last.note, 'at', v_qc_last.created_at, 'by', v_qc_last.checked_by_code) END,
    'started_at', v_start, 'done_at', v_end, 'limit_minutes', v_limit, 'used_minutes', v_used, 'timing', v_timing));

  IF v_current IS NULL AND NOT v_qc_done AND v_all_work_done THEN v_current := 'qc'; END IF;
  IF NOT v_assign_done AND NOT v_qc_done THEN v_current := 'assign'; END IF;

  v_column := CASE
    WHEN v_qc_done THEN 'ready_ri'
    WHEN v_current = 'assign' THEN 'waiting_team'
    ELSE coalesce(v_current, 'qc') END;

  -- EDP tag
  SELECT * INTO p FROM (SELECT p_ba.edp_employee_code AS code, p_ba.edp_employee_name AS name, lower(btrim(coalesce(p_ba.edp_work_status, ''))) AS st) z;
  v_edp := jsonb_build_object(
    'status', CASE WHEN upper(coalesce(p.code, '')) = 'NOT_REQUIRED' OR p.st = 'not_required' THEN 'not_needed'
                   WHEN NOT public._bodyshop_floor_role_slot_active(p.code) THEN 'not_assigned'
                   WHEN p.st = 'completed' THEN 'done' ELSE 'in_progress' END,
    'code', p.code, 'name', p.name);

  SELECT t.status, t.used_minutes, t.limit_minutes, t.due_at INTO v_step5
    FROM public.bodyshop_step_timing(p_card.id, p_now) t;

  RETURN jsonb_build_object(
    'repair_card_id', p_card.id,
    'assignment_id', p_ba.id,
    'column', v_column,
    'current_job', v_current,
    'current_job_label', public.bodyshop_floor_job_label(v_current),
    'jobs', v_jobs,
    'edp', v_edp,
    'on_hold', v_hold,
    'hold_reason', p_card.hold_reason_code,
    'hold_note', p_card.hold_note,
    'waiting_extra_approval', v_waiting_aa,
    'incharge', CASE WHEN v_inc_ok THEN jsonb_build_object('code', upper(btrim(p_ba.supervisor_employee_code)), 'name', p_ba.supervisor_employee_name) END,
    'damage_size', v_sev,
    'damage_size_missing', v_sev IS NULL,
    'arrived_at', v_arrived,
    'floor_done', v_qc_done,
    'left_floor_at', v_left_at,
    'reopened_count', coalesce(p_ba.bs_floor_reopen_count, 0),
    'crew', jsonb_build_object('workers', v_workers, 'not_needed', v_not_needed, 'to_assign', v_to_assign),
    'step5', CASE WHEN p_card.step = 5 THEN jsonb_build_object('status', v_step5.status, 'used_minutes', v_step5.used_minutes,
                                                               'limit_minutes', v_step5.limit_minutes, 'due_at', v_step5.due_at) END,
    'has_assignment', v_has_ba
  );
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_status(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$   -- card RLS applies
DECLARE k public.bodyshop_repair_cards;
BEGIN
  IF NOT public.bodyshop_floor_can_view() THEN RETURN NULL; END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN public.bodyshop_floor_status_of(k, public.bodyshop_floor_assignment_for(k), now());
END $$;

-- Every car on the floor (step 5, floor work not finished before today), with its status.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_board(p_now timestamptz DEFAULT now())
RETURNS TABLE (
  repair_card_id integer, reception_entry_id bigint, reg_number text, job_card_no text, customer_name text,
  sa_name text, payment_type text, bodyshop_floor text, branch text, location text, received_at timestamptz,
  promised_delivery_at timestamptz, step smallint, status jsonb
) LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
#variable_conflict use_column
DECLARE v_day timestamptz := public.bodyshop_floor_day_start(p_now);
BEGIN
  IF NOT public.bodyshop_floor_can_view() THEN RETURN; END IF;
  RETURN QUERY
  SELECT x.id, x.reception_entry_id, x.reg_number, x.job_card_no, x.customer_name, x.sa_name, x.payment_type,
         x.bodyshop_floor, x.branch, x.location, x.received_at, x.promised_delivery_at, x.step, x.st
    FROM (
      SELECT k.*, public.bodyshop_floor_status_of(k, public.bodyshop_floor_assignment_for(k), p_now) AS st
        FROM public.bodyshop_repair_cards k
       WHERE k.overall_status = 'active'
         AND (k.step = 5
              OR (k.step > 5 AND EXISTS (SELECT 1 FROM public.bodyshop_step_moves m
                                          WHERE m.repair_card_id = k.id AND m.from_step = 5 AND m.to_step > 5
                                            AND m.created_at >= v_day)))
    ) x
   WHERE NOT coalesce((x.st->>'floor_done')::boolean, false)
      OR coalesce((x.st->>'left_floor_at')::timestamptz, p_now) >= v_day
   ORDER BY x.id;
END $$;

-- History of one car on the floor, newest first, with names.
-- Name of a floor employee (employee_master is not readable by every floor user).
CREATE OR REPLACE FUNCTION public.bodyshop_floor_employee_name(p_code text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT e.employee_name FROM public.employee_master e
   WHERE public.bodyshop_floor_can_view() AND upper(btrim(e.employee_code)) = upper(btrim(p_code))
   ORDER BY e.is_active DESC NULLS LAST LIMIT 1 $$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_history_for(p_card_id integer)
RETURNS TABLE (at timestamptz, what text, job_key text, source text, actor_code text, actor_name text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
  SELECT h.created_at, h.what, h.job_key, h.source, h.actor_code,
         public.bodyshop_floor_employee_name(h.actor_code)
    FROM public.bodyshop_floor_history h
    JOIN public.bodyshop_repair_cards k ON k.id = p_card_id
   WHERE public.bodyshop_floor_can_view()
     AND (h.repair_card_id = k.id
          OR (h.repair_card_id IS NULL AND upper(btrim(h.job_card_number)) = upper(btrim(k.job_card_no))))
   ORDER BY h.created_at DESC
   LIMIT 200 $$;

-- ── 7. Actions ───────────────────────────────────────────────────────────────
-- Finds (or, for assigning, creates) the card's assignment row; checks rights and dealer scope.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_row_for_edit(p_card_id integer, p_create boolean, p_dealer_code text DEFAULT NULL,
  OUT o_card public.bodyshop_repair_cards, OUT o_ba public.bodyshop_assignments, OUT o_error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.bodyshop_floor_can_edit() THEN o_error := 'You do not have permission to change floor work.'; RETURN; END IF;
  SELECT * INTO o_card FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF o_card.id IS NULL THEN o_error := 'Repair card not found.'; RETURN; END IF;
  IF o_card.overall_status <> 'active' THEN o_error := 'This repair is not active.'; RETURN; END IF;
  o_ba := public.bodyshop_floor_assignment_for(o_card);
  IF o_ba.id IS NULL THEN
    IF NOT p_create THEN o_error := 'No team assigned yet.'; RETURN; END IF;
    IF btrim(coalesce(o_card.job_card_no, '')) = '' THEN o_error := 'Add the job card no. first.'; RETURN; END IF;
    IF NOT (public.is_admin() OR public.dealer_code_in_scope(p_dealer_code)
            OR public.bodyshop_job_card_in_dealer_scope(o_card.job_card_no)) THEN
      o_error := 'This car is not in your branch.'; RETURN;
    END IF;
    INSERT INTO public.bodyshop_assignments (job_card_number, repair_card_id, reception_entry_id, dealer_code, is_active, assigned_at, assigned_by)
    VALUES (upper(btrim(o_card.job_card_no)), o_card.id, o_card.reception_entry_id, nullif(btrim(coalesce(p_dealer_code, '')), ''), true, now(),
            coalesce(auth.jwt() ->> 'email', auth.uid()::text))
    RETURNING * INTO o_ba;
  ELSIF NOT (public.is_admin() OR public.bodyshop_floor_full_editor() OR public.dealer_code_in_scope(o_ba.dealer_code)
             OR public.bodyshop_job_card_in_dealer_scope(o_ba.job_card_number)) THEN
    o_error := 'This car is not in your branch.'; RETURN;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_floor_row_for_edit(integer, boolean, text) FROM PUBLIC, anon, authenticated;

-- Assign a worker / helper / incharge, or mark a job not needed (reason required).
--  p_job: assign | denting | painting | rubbing | fitting | edp
--  p_slot: worker | helper
--  p_employee_code: employee code; NULL with p_not_needed_reason → not needed
CREATE OR REPLACE FUNCTION public.bodyshop_floor_assign(
  p_card_id integer, p_job text, p_slot text, p_employee_code text,
  p_not_needed_reason text DEFAULT NULL, p_dealer_code text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r record;
  v_role text;
  v_code text := upper(btrim(coalesce(p_employee_code, '')));
  v_name text;
  v_nn boolean := v_code = '' OR v_code = 'NOT_REQUIRED';
  v_reason text := nullif(btrim(coalesce(p_not_needed_reason, '')), '');
  v_status text;
BEGIN
  v_role := CASE lower(coalesce(p_job, '')) || ':' || lower(coalesce(p_slot, 'worker'))
    WHEN 'assign:worker' THEN 'SUPERVISOR' WHEN 'denting:worker' THEN 'DENTOR' WHEN 'denting:helper' THEN 'DENTOR_HELPER'
    WHEN 'painting:worker' THEN 'PAINTER' WHEN 'painting:helper' THEN 'PAINTER_HELPER' WHEN 'rubbing:worker' THEN 'RUBBING'
    WHEN 'fitting:worker' THEN 'TECHNICIAN' WHEN 'edp:worker' THEN 'EDP' END;
  IF v_role IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown job.'); END IF;
  IF v_nn AND v_role = 'SUPERVISOR' THEN RETURN jsonb_build_object('ok', false, 'error', 'Choose the floor incharge.'); END IF;
  IF v_nn AND lower(coalesce(p_slot, 'worker')) = 'worker' AND (v_reason IS NULL OR length(v_reason) < 3) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Give a short reason why this job is not needed.');
  END IF;
  IF NOT v_nn THEN
    SELECT e.employee_name INTO v_name FROM public.employee_master e
     WHERE upper(btrim(e.employee_code)) = v_code AND coalesce(e.is_active, true) ORDER BY e.id DESC LIMIT 1;
    IF v_name IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Employee not found.'); END IF;
  END IF;

  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, true, p_dealer_code);
  IF r.o_error IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  IF (r.o_ba).bs_floor_completed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Floor work on this car is already finished.');
  END IF;

  v_status := CASE WHEN v_nn THEN 'not_required' ELSE 'work_inprocess' END;
  IF v_nn AND lower(coalesce(p_slot, 'worker')) = 'helper' THEN v_code := NULL; v_status := NULL; END IF;  -- no helper
  IF v_nn AND v_code IS NOT NULL THEN v_code := 'NOT_REQUIRED'; v_name := 'Not Required'; END IF;

  PERFORM set_config('bodyshop.floor_source', 'edited', true);
  UPDATE public.bodyshop_assignments SET
    supervisor_employee_code = CASE WHEN v_role = 'SUPERVISOR' THEN v_code ELSE supervisor_employee_code END,
    supervisor_employee_name = CASE WHEN v_role = 'SUPERVISOR' THEN v_name ELSE supervisor_employee_name END,
    supervisor_work_status = CASE WHEN v_role = 'SUPERVISOR' THEN coalesce(nullif(supervisor_work_status, ''), 'work_inprocess') ELSE supervisor_work_status END,
    supervisor_in_ts = CASE WHEN v_role = 'SUPERVISOR' THEN coalesce(supervisor_in_ts, now()) ELSE supervisor_in_ts END,
    dentor_employee_code = CASE WHEN v_role = 'DENTOR' THEN v_code ELSE dentor_employee_code END,
    dentor_employee_name = CASE WHEN v_role = 'DENTOR' THEN v_name ELSE dentor_employee_name END,
    dentor_work_status = CASE WHEN v_role = 'DENTOR' THEN v_status ELSE dentor_work_status END,
    dentor_in_ts = CASE WHEN v_role = 'DENTOR' AND NOT v_nn THEN coalesce(dentor_in_ts, now()) ELSE dentor_in_ts END,
    dentor_helper_employee_code = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_code ELSE dentor_helper_employee_code END,
    dentor_helper_employee_name = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_name ELSE dentor_helper_employee_name END,
    dentor_helper_work_status = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_status ELSE dentor_helper_work_status END,
    dentor_helper_in_ts = CASE WHEN v_role = 'DENTOR_HELPER' AND NOT v_nn THEN coalesce(dentor_helper_in_ts, now()) ELSE dentor_helper_in_ts END,
    painter_employee_code = CASE WHEN v_role = 'PAINTER' THEN v_code ELSE painter_employee_code END,
    painter_employee_name = CASE WHEN v_role = 'PAINTER' THEN v_name ELSE painter_employee_name END,
    painter_work_status = CASE WHEN v_role = 'PAINTER' THEN v_status ELSE painter_work_status END,
    painter_in_ts = CASE WHEN v_role = 'PAINTER' AND NOT v_nn THEN coalesce(painter_in_ts, now()) ELSE painter_in_ts END,
    painter_helper_employee_code = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_code ELSE painter_helper_employee_code END,
    painter_helper_employee_name = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_name ELSE painter_helper_employee_name END,
    painter_helper_work_status = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_status ELSE painter_helper_work_status END,
    painter_helper_in_ts = CASE WHEN v_role = 'PAINTER_HELPER' AND NOT v_nn THEN coalesce(painter_helper_in_ts, now()) ELSE painter_helper_in_ts END,
    rubbing_employee_code = CASE WHEN v_role = 'RUBBING' THEN v_code ELSE rubbing_employee_code END,
    rubbing_employee_name = CASE WHEN v_role = 'RUBBING' THEN v_name ELSE rubbing_employee_name END,
    rubbing_work_status = CASE WHEN v_role = 'RUBBING' THEN v_status ELSE rubbing_work_status END,
    rubbing_in_ts = CASE WHEN v_role = 'RUBBING' AND NOT v_nn THEN coalesce(rubbing_in_ts, now()) ELSE rubbing_in_ts END,
    technician_employee_code = CASE WHEN v_role = 'TECHNICIAN' THEN v_code ELSE technician_employee_code END,
    technician_employee_name = CASE WHEN v_role = 'TECHNICIAN' THEN v_name ELSE technician_employee_name END,
    technician_work_status = CASE WHEN v_role = 'TECHNICIAN' THEN v_status ELSE technician_work_status END,
    technician_in_ts = CASE WHEN v_role = 'TECHNICIAN' AND NOT v_nn THEN coalesce(technician_in_ts, now()) ELSE technician_in_ts END,
    edp_employee_code = CASE WHEN v_role = 'EDP' THEN v_code ELSE edp_employee_code END,
    edp_employee_name = CASE WHEN v_role = 'EDP' THEN v_name ELSE edp_employee_name END,
    edp_work_status = CASE WHEN v_role = 'EDP' THEN v_status ELSE edp_work_status END,
    edp_in_ts = CASE WHEN v_role = 'EDP' AND NOT v_nn THEN coalesce(edp_in_ts, now()) ELSE edp_in_ts END
  WHERE id = (r.o_ba).id;

  IF v_role NOT IN ('SUPERVISOR') AND lower(coalesce(p_slot, 'worker')) = 'worker' THEN
    IF v_nn THEN
      INSERT INTO public.bodyshop_floor_job_notes (repair_card_id, job_key, not_needed_reason, set_by_code)
      VALUES (p_card_id, lower(p_job), v_reason, nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''))
      ON CONFLICT (repair_card_id, job_key) DO UPDATE
        SET not_needed_reason = EXCLUDED.not_needed_reason, set_by = auth.uid(), set_by_code = EXCLUDED.set_by_code, set_at = now();
    ELSE
      UPDATE public.bodyshop_floor_job_notes SET not_needed_reason = NULL, set_by = auth.uid(), set_at = now()
       WHERE repair_card_id = p_card_id AND job_key = lower(p_job) AND not_needed_reason IS NOT NULL;
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true, 'assignment_id', (r.o_ba).id);
END $$;

-- Damage size (asked during "Assign a team" when missing).
CREATE OR REPLACE FUNCTION public.bodyshop_floor_set_damage_size(p_card_id integer, p_size text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record;
BEGIN
  IF p_size NOT IN ('minor', 'medium', 'major') THEN RETURN jsonb_build_object('ok', false, 'error', 'Choose minor, medium or major.'); END IF;
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, false);
  IF r.o_error IS NOT NULL AND r.o_error <> 'No team assigned yet.' THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  UPDATE public.bodyshop_repair_cards SET damage_severity = p_size WHERE id = p_card_id;
  INSERT INTO public.bodyshop_floor_history (repair_card_id, job_key, what, source, actor_code)
  VALUES (p_card_id, 'assign', 'Damage size: ' || p_size, 'edited', nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''));
  RETURN jsonb_build_object('ok', true);
END $$;

-- Put on hold / take off hold (floor screen). Pauses every clock (existing hold events).
CREATE OR REPLACE FUNCTION public.bodyshop_floor_set_hold(p_card_id integer, p_reason_code text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; k public.bodyshop_repair_cards;
BEGIN
  IF p_reason_code NOT IN ('parts','insurance_approval','customer_approval','surveyor','payment','paint_booth','colour_mismatch','other') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose a hold reason.');
  END IF;
  IF p_reason_code = 'other' AND length(btrim(coalesce(p_note, ''))) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Write what the car is waiting for.');
  END IF;
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, false);
  IF r.o_error IS NOT NULL AND r.o_error <> 'No team assigned yet.' THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  k := r.o_card;
  UPDATE public.bodyshop_repair_cards
     SET hold_reason_code = p_reason_code,
         hold_started_at = CASE WHEN k.hold_reason_code IS DISTINCT FROM p_reason_code THEN now() ELSE hold_started_at END,
         hold_note = nullif(btrim(coalesce(p_note, '')), '')
   WHERE id = k.id;
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (k.id, k.step, 'on_hold', jsonb_build_object('reason', p_reason_code, 'note', p_note, 'reg_number', k.reg_number,
          'job_card_no', k.job_card_no, 'from', 'floor'), auth.uid());
  INSERT INTO public.bodyshop_floor_history (repair_card_id, job_card_number, what, detail, source, actor_code)
  VALUES (k.id, k.job_card_no, 'Put on hold: ' || replace(p_reason_code, '_', ' '), jsonb_build_object('note', p_note), 'edited',
          nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''));
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_clear_hold(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, false);
  IF r.o_error IS NOT NULL AND r.o_error <> 'No team assigned yet.' THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  IF (r.o_card).hold_reason_code IS NULL THEN RETURN jsonb_build_object('ok', true, 'already_clear', true); END IF;
  UPDATE public.bodyshop_repair_cards SET hold_reason_code = NULL, hold_started_at = NULL, hold_note = NULL WHERE id = p_card_id;
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (p_card_id, (r.o_card).step, 'hold_cleared', jsonb_build_object('reg_number', (r.o_card).reg_number, 'from', 'floor'), auth.uid());
  INSERT INTO public.bodyshop_floor_history (repair_card_id, job_card_number, what, source, actor_code)
  VALUES (p_card_id, (r.o_card).job_card_no, 'Hold removed', 'edited', nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''));
  RETURN jsonb_build_object('ok', true);
END $$;

-- Extra damage found on the floor (web). Same effect as the app's "Found extra damage" problem:
-- car on hold (other) with the note, whole-team alert, history. Approval itself stays on the
-- Repair Tracker (additional approval); the board shows "Waiting extra approval" while it is pending.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_report_extra_damage(p_card_id integer, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; k public.bodyshop_repair_cards; v_note text := btrim(coalesce(p_note, ''));
BEGIN
  IF length(v_note) < 3 THEN RETURN jsonb_build_object('ok', false, 'error', 'Write what extra damage was found.'); END IF;
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, false);
  IF r.o_error IS NOT NULL AND r.o_error <> 'No team assigned yet.' THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  k := r.o_card;
  UPDATE public.bodyshop_repair_cards
     SET hold_reason_code = 'other',
         hold_started_at = CASE WHEN k.hold_reason_code IS DISTINCT FROM 'other' THEN now() ELSE hold_started_at END,
         hold_note = left('Found extra damage: ' || v_note, 500)
   WHERE id = k.id;
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (k.id, k.step, 'extra_damage', jsonb_build_object('note', v_note, 'reg_number', k.reg_number,
          'job_card_no', k.job_card_no, 'from', 'floor'), auth.uid());
  INSERT INTO public.bodyshop_floor_history (repair_card_id, job_card_number, what, detail, source, actor_code)
  VALUES (k.id, k.job_card_no, 'Extra damage found', jsonb_build_object('note', v_note), 'edited',
          nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''));
  RETURN jsonb_build_object('ok', true);
END $$;

-- The repair-card hold (Repair Tracker) accepts the floor reasons too.
CREATE OR REPLACE FUNCTION public.bodyshop_set_hold(p_card_id integer, p_reason_code text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE k public.bodyshop_repair_cards;
BEGIN
  IF NOT public.has_module_modify('bodyshop_repair') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.');
  END IF;
  IF p_reason_code NOT IN ('parts','insurance_approval','customer_approval','surveyor','payment','paint_booth','colour_mismatch','other') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose a hold reason.');
  END IF;
  IF p_reason_code = 'other' AND length(btrim(coalesce(p_note, ''))) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Write what the car is waiting for.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF k.overall_status <> 'active' THEN RETURN jsonb_build_object('ok', false, 'error', 'This repair is not active.'); END IF;
  UPDATE public.bodyshop_repair_cards
     SET hold_reason_code = p_reason_code,
         hold_started_at = CASE WHEN k.hold_reason_code IS DISTINCT FROM p_reason_code THEN now() ELSE hold_started_at END,
         hold_note = nullif(btrim(coalesce(p_note, '')), '')
   WHERE id = k.id;
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (k.id, k.step, 'on_hold',
          jsonb_build_object('reason', p_reason_code, 'note', p_note, 'reg_number', k.reg_number, 'job_card_no', k.job_card_no),
          auth.uid());
  RETURN jsonb_build_object('ok', true);
END $$;

-- Quality check. Pass → floor done + card QC pass (stage resolver moves the car to step 6).
-- Fail → defect + job to redo; that job is opened again and the car counts as reopened.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_qc(p_card_id integer, p_pass boolean, p_defect text DEFAULT NULL,
  p_back_to text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r record;
  st jsonb;
  v_me text := nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), '');
  v_who text := coalesce((SELECT e.employee_name FROM public.employee_master e WHERE upper(btrim(e.employee_code)) = v_me LIMIT 1),
                         auth.jwt() ->> 'email', 'Floor incharge');
  v_back text;
  v_job jsonb;
  v_roles text[];
  ro text;
BEGIN
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, false);
  IF r.o_error IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  st := public.bodyshop_floor_status_of(r.o_card, r.o_ba, now());
  IF coalesce((st->>'floor_done')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Quality check is already passed.');
  END IF;
  IF st->>'current_job' IS DISTINCT FROM 'qc' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Quality check opens when every job is done or not needed.');
  END IF;

  PERFORM set_config('bodyshop.floor_source', 'edited', true);
  IF p_pass THEN
    INSERT INTO public.bodyshop_floor_qc_checks (repair_card_id, assignment_id, result, note, checked_by_code)
    VALUES (p_card_id, (r.o_ba).id, 'pass', nullif(btrim(coalesce(p_note, '')), ''), v_me);
    -- old per-role QC table, so the existing reports keep working
    FOR ro IN SELECT s.floor_role FROM public.bodyshop_floor_slots(r.o_ba) s
               WHERE s.floor_role IN ('DENTOR', 'PAINTER', 'TECHNICIAN') AND public._bodyshop_floor_role_slot_active(s.employee_code) LOOP
      INSERT INTO public.bodyshop_floor_worker_role_qc (job_card_number, repair_card_id, floor_role, employee_code, qc_status, checked_at)
      SELECT (r.o_ba).job_card_number, p_card_id, ro, s.employee_code, 'pass', now()
        FROM public.bodyshop_floor_slots(r.o_ba) s WHERE s.floor_role = ro;
    END LOOP;
    UPDATE public.bodyshop_assignments
       SET bs_floor_completed_at = now(), bs_floor_completed_by = v_who,
           supervisor_work_status = CASE WHEN public._bodyshop_floor_role_slot_active(supervisor_employee_code) THEN 'completed' ELSE supervisor_work_status END,
           supervisor_out_ts = CASE WHEN public._bodyshop_floor_role_slot_active(supervisor_employee_code) THEN coalesce(supervisor_out_ts, now()) ELSE supervisor_out_ts END
     WHERE id = (r.o_ba).id;
    UPDATE public.bodyshop_repair_cards
       SET qc_status = 'pass', qc_checked_at = now(), qc_checked_by = v_who, qc_passed_at = now(), qc_passed_by = v_who,
           floor_status = 'completed'
     WHERE id = p_card_id;
    RETURN jsonb_build_object('ok', true, 'result', 'pass');
  END IF;

  IF p_defect IS NULL OR p_defect NOT IN ('colour_mismatch','dust','orange_peel','runs_sags','denting_finish','fitting_gap','other') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose the defect.');
  END IF;
  IF p_defect = 'other' AND length(btrim(coalesce(p_note, ''))) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Describe the defect.');
  END IF;
  v_back := coalesce(nullif(lower(btrim(coalesce(p_back_to, ''))), ''),
                     CASE p_defect WHEN 'denting_finish' THEN 'denting' WHEN 'fitting_gap' THEN 'fitting' ELSE 'painting' END);
  SELECT j INTO v_job FROM jsonb_array_elements(st->'jobs') j WHERE j->>'key' = v_back;
  IF v_job IS NULL OR v_job->>'status' <> 'done' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose a job that was done to send the car back to.');
  END IF;
  v_roles := CASE v_back WHEN 'denting' THEN ARRAY['DENTOR','DENTOR_HELPER'] WHEN 'painting' THEN ARRAY['PAINTER','PAINTER_HELPER']
                         WHEN 'rubbing' THEN ARRAY['RUBBING'] ELSE ARRAY['TECHNICIAN'] END;

  INSERT INTO public.bodyshop_floor_qc_checks (repair_card_id, assignment_id, result, defect_type, back_to_job, note, checked_by_code)
  VALUES (p_card_id, (r.o_ba).id, 'fail', p_defect, v_back, nullif(btrim(coalesce(p_note, '')), ''), v_me);
  FOR ro IN SELECT unnest(v_roles) LOOP
    IF ro IN ('DENTOR', 'PAINTER', 'TECHNICIAN') THEN
      INSERT INTO public.bodyshop_floor_worker_role_qc (job_card_number, repair_card_id, floor_role, employee_code, qc_status, fail_reason, checked_at)
      SELECT (r.o_ba).job_card_number, p_card_id, ro, s.employee_code, 'fail', p_defect || coalesce(': ' || nullif(btrim(p_note), ''), ''), now()
        FROM public.bodyshop_floor_slots(r.o_ba) s WHERE s.floor_role = ro AND public._bodyshop_floor_role_slot_active(s.employee_code);
    END IF;
  END LOOP;
  -- reopen the job (completion times are kept in the history and the QC log)
  UPDATE public.bodyshop_assignments SET
    dentor_work_status = CASE WHEN 'DENTOR' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(dentor_employee_code) THEN 'work_inprocess' ELSE dentor_work_status END,
    dentor_out_ts = CASE WHEN 'DENTOR' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(dentor_employee_code) THEN NULL ELSE dentor_out_ts END,
    dentor_helper_work_status = CASE WHEN 'DENTOR_HELPER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(dentor_helper_employee_code) THEN 'work_inprocess' ELSE dentor_helper_work_status END,
    dentor_helper_out_ts = CASE WHEN 'DENTOR_HELPER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(dentor_helper_employee_code) THEN NULL ELSE dentor_helper_out_ts END,
    painter_work_status = CASE WHEN 'PAINTER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(painter_employee_code) THEN 'work_inprocess' ELSE painter_work_status END,
    painter_out_ts = CASE WHEN 'PAINTER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(painter_employee_code) THEN NULL ELSE painter_out_ts END,
    painter_helper_work_status = CASE WHEN 'PAINTER_HELPER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(painter_helper_employee_code) THEN 'work_inprocess' ELSE painter_helper_work_status END,
    painter_helper_out_ts = CASE WHEN 'PAINTER_HELPER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(painter_helper_employee_code) THEN NULL ELSE painter_helper_out_ts END,
    rubbing_work_status = CASE WHEN 'RUBBING' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(rubbing_employee_code) THEN 'work_inprocess' ELSE rubbing_work_status END,
    rubbing_out_ts = CASE WHEN 'RUBBING' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(rubbing_employee_code) THEN NULL ELSE rubbing_out_ts END,
    technician_work_status = CASE WHEN 'TECHNICIAN' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(technician_employee_code) THEN 'work_inprocess' ELSE technician_work_status END,
    technician_out_ts = CASE WHEN 'TECHNICIAN' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(technician_employee_code) THEN NULL ELSE technician_out_ts END,
    bs_floor_reopen_count = coalesce(bs_floor_reopen_count, 0) + 1,
    bs_floor_last_reopened_at = now(),
    bs_floor_last_reopen_reason = 'QC fail: ' || replace(p_defect, '_', ' ') || coalesce(' — ' || nullif(btrim(p_note), ''), '')
  WHERE id = (r.o_ba).id;
  UPDATE public.bodyshop_repair_cards
     SET qc_status = 'fail', qc_checked_at = now(), qc_checked_by = v_who, qc_defect_type = p_defect,
         qc_fail_reason = nullif(btrim(coalesce(p_note, '')), '')
   WHERE id = p_card_id;
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (p_card_id, (r.o_card).step, 'qc_fail', jsonb_build_object('reg_number', (r.o_card).reg_number, 'defect', p_defect,
          'back_to', v_back, 'note', p_note), auth.uid());
  RETURN jsonb_build_object('ok', true, 'result', 'fail', 'back_to', v_back);
END $$;

-- Manager-only exception: floor done without all jobs. Reason required; shows in Manager control.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_exception_done(p_card_id integer, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r record;
  v_me text := nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), '');
  v_who text;
BEGIN
  IF NOT public.bodyshop_is_step_manager() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can mark the floor done without all jobs.');
  END IF;
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Write why the floor is done without all jobs.');
  END IF;
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, false);
  IF r.o_error IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  IF (r.o_ba).bs_floor_completed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Floor work on this car is already finished.');
  END IF;
  v_who := coalesce((SELECT e.employee_name FROM public.employee_master e WHERE upper(btrim(e.employee_code)) = v_me LIMIT 1),
                    auth.jwt() ->> 'email', 'Manager');
  PERFORM set_config('bodyshop.floor_source', 'edited', true);
  UPDATE public.bodyshop_assignments SET bs_floor_completed_at = now(), bs_floor_completed_by = v_who || ' (exception)'
   WHERE id = (r.o_ba).id;
  INSERT INTO public.bodyshop_floor_history (repair_card_id, assignment_id, job_card_number, job_key, what, detail, source, actor_code)
  VALUES (p_card_id, (r.o_ba).id, (r.o_ba).job_card_number, 'qc', 'Manager exception: floor done without all jobs',
          jsonb_build_object('reason', btrim(p_reason), 'exception', true), 'edited', v_me);
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (p_card_id, (r.o_card).step, 'floor_exception', jsonb_build_object('reg_number', (r.o_card).reg_number,
          'reason', btrim(p_reason), 'by', v_who), auth.uid());
  RETURN jsonb_build_object('ok', true);
END $$;

-- Settings (manager only): floor limits and load thresholds.
CREATE OR REPLACE FUNCTION public.bodyshop_update_floor_settings(p_floor_limits jsonb DEFAULT NULL, p_floor_load jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k text; v jsonb; s text;
BEGIN
  IF NOT public.bodyshop_is_step_manager() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can change the settings.');
  END IF;
  IF p_floor_limits IS NOT NULL THEN
    FOR k IN SELECT unnest(ARRAY['assign','denting','painting','rubbing','fitting','edp','qc']) LOOP
      v := p_floor_limits -> k;
      IF k IN ('denting', 'painting') THEN
        IF jsonb_typeof(v) <> 'object' THEN RETURN jsonb_build_object('ok', false, 'error', 'Missing ' || k || ' limits.'); END IF;
        FOREACH s IN ARRAY ARRAY['minor','medium','major'] LOOP
          IF coalesce((v ->> s)::numeric, 0) < 30 THEN
            RETURN jsonb_build_object('ok', false, 'error', initcap(k) || ' ' || s || ': at least 30 minutes.');
          END IF;
        END LOOP;
      ELSIF coalesce((v #>> '{}')::numeric, 0) < 30 THEN
        RETURN jsonb_build_object('ok', false, 'error', public.bodyshop_floor_job_label(k) || ': at least 30 minutes.');
      END IF;
    END LOOP;
  END IF;
  IF p_floor_load IS NOT NULL AND (coalesce((p_floor_load ->> 'full_waiting')::integer, 0) < 1
                                   OR coalesce((p_floor_load ->> 'overloaded_cars')::integer, 0) < 2) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Load thresholds: waiting at least 1, overloaded at least 2 cars.');
  END IF;
  UPDATE public.bodyshop_step_config
     SET floor_limits = coalesce(p_floor_limits, floor_limits),
         floor_load = coalesce(p_floor_load, floor_load),
         updated_by = auth.uid(), updated_at = now()
   WHERE id = 1;
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── 8. Grants ────────────────────────────────────────────────────────────────
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'bodyshop_floor_can_view()', 'bodyshop_floor_can_edit()', 'bodyshop_floor_employee_name(text)',
    'bodyshop_floor_status_of(public.bodyshop_repair_cards, public.bodyshop_assignments, timestamptz)',
    'bodyshop_floor_status(integer)', 'bodyshop_floor_board(timestamptz)', 'bodyshop_floor_history_for(integer)',
    'bodyshop_floor_assign(integer, text, text, text, text, text)', 'bodyshop_floor_set_damage_size(integer, text)',
    'bodyshop_floor_set_hold(integer, text, text)', 'bodyshop_floor_clear_hold(integer)', 'bodyshop_floor_report_extra_damage(integer, text)',
    'bodyshop_floor_qc(integer, boolean, text, text, text)', 'bodyshop_floor_exception_done(integer, text)',
    'bodyshop_update_floor_settings(jsonb, jsonb)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END $$;

COMMIT;
