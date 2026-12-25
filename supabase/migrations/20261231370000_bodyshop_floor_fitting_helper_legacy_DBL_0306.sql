-- DBL-0306 (part 2): the fitting helper (FITTING_HELPER, columns fitting_helper_*) in the older floor functions.
-- Needs 20261231360000_bodyshop_floor_fitting_helper_DBL_0306.sql (the columns). Production only: these older
-- functions and the daily-log table are not in the local test schema (supabase/tests/bodyshop_steps).
-- Every body below is the LIVE production definition (read 25 Dec 2026 with pg_get_functiondef) with lines only added:
--   * bodyshop_assignments_merge_active_insert (trigger): a replacement assignment row keeps the fitting helper
--     (7 COALESCE lines, like every other slot). Without this a re-saved row would lose the helper.
--   * reopen_bodyshop_floor_for_rework: counts and resets the fitting helper like the other workers.
--   * bodyshop_floor_work_user_assigned_to_jc: the fitting helper may add photos to their own daily log.
--   * bodyshop_floor_role_daily_logs.floor_role check: the same six roles plus FITTING_HELPER (owner approved,
--     D1 Option A), so the helper's photo + Done is saved. Added NOT VALID, then validated: existing rows are kept.
-- Not changed: bodyshop_assignments_block_manual_worker_complete (20261005160000) is not on production (no such
-- function or trigger), so nothing is added for it. Pay, the old Floor Work role list and the support roles are unchanged.
-- Cars without a fitting helper: the new columns are NULL, so every function behaves exactly as before.
-- Safe to run twice.
-- Rollback: supabase/sql_checks/rollback/bodyshop_floor_fitting_helper_rollback_DBL_0306.sql

BEGIN;

-- ── 1. Daily logs: allow FITTING_HELPER ─────────────────────────────────────
ALTER TABLE public.bodyshop_floor_role_daily_logs DROP CONSTRAINT IF EXISTS bodyshop_floor_role_daily_logs_role_check;
ALTER TABLE public.bodyshop_floor_role_daily_logs ADD CONSTRAINT bodyshop_floor_role_daily_logs_role_check
  CHECK (floor_role = ANY (ARRAY['DENTOR'::text, 'DENTOR_HELPER'::text, 'PAINTER'::text, 'PAINTER_HELPER'::text,
                                 'TECHNICIAN'::text, 'RUBBING'::text, 'FITTING_HELPER'::text])) NOT VALID;
ALTER TABLE public.bodyshop_floor_role_daily_logs VALIDATE CONSTRAINT bodyshop_floor_role_daily_logs_role_check;

-- ── 2. Replacement assignment row keeps the fitting helper ──────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_assignments_merge_active_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  old public.bodyshop_assignments%ROWTYPE;
BEGIN
  IF coalesce(NEW.is_active, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  SELECT *
  INTO old
  FROM public.bodyshop_assignments
  WHERE is_active = true
    AND upper(btrim(job_card_number)) = upper(btrim(coalesce(NEW.job_card_number, '')))
  ORDER BY id DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  UPDATE public.bodyshop_assignments
  SET is_active = false
  WHERE id = old.id;

  NEW.repair_card_id := COALESCE(NEW.repair_card_id, old.repair_card_id);
  NEW.reception_entry_id := COALESCE(NEW.reception_entry_id, old.reception_entry_id);
  NEW.dealer_code := COALESCE(NULLIF(btrim(NEW.dealer_code), ''), old.dealer_code);
  NEW.bs_floor_completed_at := COALESCE(NEW.bs_floor_completed_at, old.bs_floor_completed_at);
  NEW.bs_floor_completed_by := COALESCE(NEW.bs_floor_completed_by, old.bs_floor_completed_by);

  NEW.dentor_employee_code := COALESCE(NEW.dentor_employee_code, old.dentor_employee_code);
  NEW.dentor_employee_name := COALESCE(NEW.dentor_employee_name, old.dentor_employee_name);
  NEW.dentor_work_status := COALESCE(NEW.dentor_work_status, old.dentor_work_status);
  NEW.dentor_in_ts := COALESCE(NEW.dentor_in_ts, old.dentor_in_ts);
  NEW.dentor_remark := COALESCE(NEW.dentor_remark, old.dentor_remark);
  NEW.dentor_out_ts := COALESCE(NEW.dentor_out_ts, old.dentor_out_ts);
  NEW.dentor_completed_by := COALESCE(NEW.dentor_completed_by, old.dentor_completed_by);

  NEW.painter_employee_code := COALESCE(NEW.painter_employee_code, old.painter_employee_code);
  NEW.painter_employee_name := COALESCE(NEW.painter_employee_name, old.painter_employee_name);
  NEW.painter_work_status := COALESCE(NEW.painter_work_status, old.painter_work_status);
  NEW.painter_in_ts := COALESCE(NEW.painter_in_ts, old.painter_in_ts);
  NEW.painter_remark := COALESCE(NEW.painter_remark, old.painter_remark);
  NEW.painter_out_ts := COALESCE(NEW.painter_out_ts, old.painter_out_ts);
  NEW.painter_completed_by := COALESCE(NEW.painter_completed_by, old.painter_completed_by);

  NEW.technician_employee_code := COALESCE(NEW.technician_employee_code, old.technician_employee_code);
  NEW.technician_employee_name := COALESCE(NEW.technician_employee_name, old.technician_employee_name);
  NEW.technician_work_status := COALESCE(NEW.technician_work_status, old.technician_work_status);
  NEW.technician_in_ts := COALESCE(NEW.technician_in_ts, old.technician_in_ts);
  NEW.technician_remark := COALESCE(NEW.technician_remark, old.technician_remark);
  NEW.technician_out_ts := COALESCE(NEW.technician_out_ts, old.technician_out_ts);
  NEW.technician_completed_by := COALESCE(NEW.technician_completed_by, old.technician_completed_by);

  NEW.supervisor_employee_code := COALESCE(NEW.supervisor_employee_code, old.supervisor_employee_code);
  NEW.supervisor_employee_name := COALESCE(NEW.supervisor_employee_name, old.supervisor_employee_name);
  NEW.supervisor_work_status := COALESCE(NEW.supervisor_work_status, old.supervisor_work_status);
  NEW.supervisor_in_ts := COALESCE(NEW.supervisor_in_ts, old.supervisor_in_ts);
  NEW.supervisor_remark := COALESCE(NEW.supervisor_remark, old.supervisor_remark);
  NEW.supervisor_out_ts := COALESCE(NEW.supervisor_out_ts, old.supervisor_out_ts);
  NEW.supervisor_completed_by := COALESCE(NEW.supervisor_completed_by, old.supervisor_completed_by);

  NEW.dentor_helper_employee_code := COALESCE(NEW.dentor_helper_employee_code, old.dentor_helper_employee_code);
  NEW.dentor_helper_employee_name := COALESCE(NEW.dentor_helper_employee_name, old.dentor_helper_employee_name);
  NEW.dentor_helper_work_status := COALESCE(NEW.dentor_helper_work_status, old.dentor_helper_work_status);
  NEW.dentor_helper_in_ts := COALESCE(NEW.dentor_helper_in_ts, old.dentor_helper_in_ts);
  NEW.dentor_helper_remark := COALESCE(NEW.dentor_helper_remark, old.dentor_helper_remark);
  NEW.dentor_helper_out_ts := COALESCE(NEW.dentor_helper_out_ts, old.dentor_helper_out_ts);
  NEW.dentor_helper_completed_by := COALESCE(NEW.dentor_helper_completed_by, old.dentor_helper_completed_by);

  NEW.painter_helper_employee_code := COALESCE(NEW.painter_helper_employee_code, old.painter_helper_employee_code);
  NEW.painter_helper_employee_name := COALESCE(NEW.painter_helper_employee_name, old.painter_helper_employee_name);
  NEW.painter_helper_work_status := COALESCE(NEW.painter_helper_work_status, old.painter_helper_work_status);
  NEW.painter_helper_in_ts := COALESCE(NEW.painter_helper_in_ts, old.painter_helper_in_ts);
  NEW.painter_helper_remark := COALESCE(NEW.painter_helper_remark, old.painter_helper_remark);
  NEW.painter_helper_out_ts := COALESCE(NEW.painter_helper_out_ts, old.painter_helper_out_ts);
  NEW.painter_helper_completed_by := COALESCE(NEW.painter_helper_completed_by, old.painter_helper_completed_by);

  NEW.rubbing_employee_code := COALESCE(NEW.rubbing_employee_code, old.rubbing_employee_code);
  NEW.rubbing_employee_name := COALESCE(NEW.rubbing_employee_name, old.rubbing_employee_name);
  NEW.rubbing_work_status := COALESCE(NEW.rubbing_work_status, old.rubbing_work_status);
  NEW.rubbing_in_ts := COALESCE(NEW.rubbing_in_ts, old.rubbing_in_ts);
  NEW.rubbing_remark := COALESCE(NEW.rubbing_remark, old.rubbing_remark);
  NEW.rubbing_out_ts := COALESCE(NEW.rubbing_out_ts, old.rubbing_out_ts);
  NEW.rubbing_completed_by := COALESCE(NEW.rubbing_completed_by, old.rubbing_completed_by);

  -- DBL-0306: fitting helper
  NEW.fitting_helper_employee_code := COALESCE(NEW.fitting_helper_employee_code, old.fitting_helper_employee_code);
  NEW.fitting_helper_employee_name := COALESCE(NEW.fitting_helper_employee_name, old.fitting_helper_employee_name);
  NEW.fitting_helper_work_status := COALESCE(NEW.fitting_helper_work_status, old.fitting_helper_work_status);
  NEW.fitting_helper_in_ts := COALESCE(NEW.fitting_helper_in_ts, old.fitting_helper_in_ts);
  NEW.fitting_helper_remark := COALESCE(NEW.fitting_helper_remark, old.fitting_helper_remark);
  NEW.fitting_helper_out_ts := COALESCE(NEW.fitting_helper_out_ts, old.fitting_helper_out_ts);
  NEW.fitting_helper_completed_by := COALESCE(NEW.fitting_helper_completed_by, old.fitting_helper_completed_by);

  NEW.edp_employee_code := COALESCE(NEW.edp_employee_code, old.edp_employee_code);
  NEW.edp_employee_name := COALESCE(NEW.edp_employee_name, old.edp_employee_name);
  NEW.edp_work_status := COALESCE(NEW.edp_work_status, old.edp_work_status);
  NEW.edp_in_ts := COALESCE(NEW.edp_in_ts, old.edp_in_ts);
  NEW.edp_remark := COALESCE(NEW.edp_remark, old.edp_remark);
  NEW.edp_out_ts := COALESCE(NEW.edp_out_ts, old.edp_out_ts);
  NEW.edp_completed_by := COALESCE(NEW.edp_completed_by,old.edp_completed_by);

  NEW.parts_incharge_employee_code := COALESCE(NEW.parts_incharge_employee_code, old.parts_incharge_employee_code);
  NEW.parts_incharge_employee_name := COALESCE(NEW.parts_incharge_employee_name, old.parts_incharge_employee_name);
  NEW.parts_incharge_work_status := COALESCE(NEW.parts_incharge_work_status, old.parts_incharge_work_status);
  NEW.parts_incharge_in_ts := COALESCE(NEW.parts_incharge_in_ts, old.parts_incharge_in_ts);
  NEW.parts_incharge_remark := COALESCE(NEW.parts_incharge_remark, old.parts_incharge_remark);
  NEW.parts_incharge_out_ts := COALESCE(NEW.parts_incharge_out_ts, old.parts_incharge_out_ts);
  NEW.parts_incharge_completed_by := COALESCE(NEW.parts_incharge_completed_by, old.parts_incharge_completed_by);

  RETURN NEW;
END;
$function$;

-- ── 3. Reopen for rework: the fitting helper is reset like the other workers ─
CREATE OR REPLACE FUNCTION public.reopen_bodyshop_floor_for_rework(p_job_card_number text, p_reason text DEFAULT NULL::text, p_reset_worker_roles boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_jc text := upper(trim(p_job_card_number));
  v_row public.bodyshop_assignments%ROWTYPE;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_reset boolean := coalesce(p_reset_worker_roles, true);
  v_remark_line text;
  v_reset_count int := 0;
BEGIN
  IF v_jc = '' THEN
    RETURN jsonb_build_object('error', 'Job card number is required');
  END IF;

  IF v_reason IS NULL OR length(v_reason) < 3 THEN
    RETURN jsonb_build_object('error', 'Reopen reason is required (at least 3 characters)');
  END IF;

  IF NOT (
    public.is_admin()
    OR public.has_module_modify('bodyshop_floor')
    OR public.user_is_linked_bodyshop_floor_incharge()
  ) THEN
    RETURN jsonb_build_object('error', 'Only Admin or Floor Incharge can reopen the floor for rework');
  END IF;

  SELECT * INTO v_row
  FROM public.bodyshop_assignments ba
  WHERE upper(trim(ba.job_card_number)) = v_jc
    AND ba.is_active = true
  ORDER BY ba.id DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Active floor assignment not found for this job card');
  END IF;

  IF NOT public.dealer_code_in_scope(v_row.dealer_code) THEN
    RETURN jsonb_build_object('error', 'Dealer scope denied');
  END IF;

  IF v_row.bs_floor_completed_at IS NULL THEN
    RETURN jsonb_build_object('error', 'Floor is not marked complete — nothing to reopen');
  END IF;

  IF v_reset THEN
    IF public._bodyshop_floor_role_slot_active(v_row.supervisor_employee_code)
       AND lower(coalesce(trim(v_row.supervisor_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.dentor_employee_code)
       AND lower(coalesce(trim(v_row.dentor_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.dentor_helper_employee_code)
       AND lower(coalesce(trim(v_row.dentor_helper_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.painter_employee_code)
       AND lower(coalesce(trim(v_row.painter_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.painter_helper_employee_code)
       AND lower(coalesce(trim(v_row.painter_helper_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.technician_employee_code)
       AND lower(coalesce(trim(v_row.technician_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.rubbing_employee_code)
       AND lower(coalesce(trim(v_row.rubbing_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    -- DBL-0306: fitting helper
    IF public._bodyshop_floor_role_slot_active(v_row.fitting_helper_employee_code)
       AND lower(coalesce(trim(v_row.fitting_helper_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
  END IF;

  v_remark_line :=
    'Rework reopen #' || (coalesce(v_row.bs_floor_reopen_count, 0) + 1)::text
    || ' ('
    || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')
    || ' IST): '
    || v_reason;

  UPDATE public.bodyshop_assignments ba
  SET
    bs_floor_completed_at = NULL,
    bs_floor_completed_by = NULL,
    bs_floor_reopen_count = coalesce(ba.bs_floor_reopen_count, 0) + 1,
    bs_floor_last_reopened_at = now(),
    bs_floor_last_reopen_reason = v_reason,
    supervisor_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.supervisor_employee_code, ba.supervisor_work_status, ba.supervisor_in_ts),
    supervisor_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.supervisor_employee_code, ba.supervisor_work_status, ba.supervisor_in_ts),
    supervisor_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.supervisor_employee_code, ba.supervisor_work_status, ba.supervisor_out_ts),
    supervisor_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.supervisor_employee_code, ba.supervisor_work_status, ba.supervisor_completed_by),
    supervisor_remark = trim(both E'\n' from concat(coalesce(ba.supervisor_remark, ''), E'\n', v_remark_line)),
    dentor_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.dentor_employee_code, ba.dentor_work_status, ba.dentor_in_ts),
    dentor_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.dentor_employee_code, ba.dentor_work_status, ba.dentor_in_ts),
    dentor_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.dentor_employee_code, ba.dentor_work_status, ba.dentor_out_ts),
    dentor_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.dentor_employee_code, ba.dentor_work_status, ba.dentor_completed_by),
    dentor_helper_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.dentor_helper_employee_code, ba.dentor_helper_work_status, ba.dentor_helper_in_ts),
    dentor_helper_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.dentor_helper_employee_code, ba.dentor_helper_work_status, ba.dentor_helper_in_ts),
    dentor_helper_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.dentor_helper_employee_code, ba.dentor_helper_work_status, ba.dentor_helper_out_ts),
    dentor_helper_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.dentor_helper_employee_code, ba.dentor_helper_work_status, ba.dentor_helper_completed_by),
    painter_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.painter_employee_code, ba.painter_work_status, ba.painter_in_ts),
    painter_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.painter_employee_code, ba.painter_work_status, ba.painter_in_ts),
    painter_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.painter_employee_code, ba.painter_work_status, ba.painter_out_ts),
    painter_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.painter_employee_code, ba.painter_work_status, ba.painter_completed_by),
    painter_helper_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.painter_helper_employee_code, ba.painter_helper_work_status, ba.painter_helper_in_ts),
    painter_helper_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.painter_helper_employee_code, ba.painter_helper_work_status, ba.painter_helper_in_ts),
    painter_helper_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.painter_helper_employee_code, ba.painter_helper_work_status, ba.painter_helper_out_ts),
    painter_helper_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.painter_helper_employee_code, ba.painter_helper_work_status, ba.painter_helper_completed_by),
    technician_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.technician_employee_code, ba.technician_work_status, ba.technician_in_ts),
    technician_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.technician_employee_code, ba.technician_work_status, ba.technician_in_ts),
    technician_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.technician_employee_code, ba.technician_work_status, ba.technician_out_ts),
    technician_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.technician_employee_code, ba.technician_work_status, ba.technician_completed_by),
    rubbing_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.rubbing_employee_code, ba.rubbing_work_status, ba.rubbing_in_ts),
    rubbing_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.rubbing_employee_code, ba.rubbing_work_status, ba.rubbing_in_ts),
    rubbing_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.rubbing_employee_code, ba.rubbing_work_status, ba.rubbing_out_ts),
    rubbing_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.rubbing_employee_code, ba.rubbing_work_status, ba.rubbing_completed_by),
    -- DBL-0306: fitting helper
    fitting_helper_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.fitting_helper_employee_code, ba.fitting_helper_work_status, ba.fitting_helper_in_ts),
    fitting_helper_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.fitting_helper_employee_code, ba.fitting_helper_work_status, ba.fitting_helper_in_ts),
    fitting_helper_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.fitting_helper_employee_code, ba.fitting_helper_work_status, ba.fitting_helper_out_ts),
    fitting_helper_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.fitting_helper_employee_code, ba.fitting_helper_work_status, ba.fitting_helper_completed_by),
    updated_at = now()
  WHERE ba.id = v_row.id;

  RETURN jsonb_build_object(
    'ok', true,
    'assignment_id', v_row.id,
    'job_card_number', v_jc,
    'roles_reset_to_in_process', v_reset_count,
    'reset_worker_roles', v_reset,
    'bs_floor_reopen_count', coalesce(v_row.bs_floor_reopen_count, 0) + 1,
    'reopen_reason', v_reason
  );
END;
$function$;

-- ── 4. Daily-log photos: the fitting helper's own log ───────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_floor_work_user_assigned_to_jc(p_job_card_number text, p_floor_role text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH me AS (
    SELECT upper(trim(public.my_employee_code())) AS code
  ),
  jc AS (
    SELECT upper(trim(coalesce(p_job_card_number, ''))) AS k
  ),
  role AS (
    SELECT upper(trim(coalesce(p_floor_role, ''))) AS r
  )
  SELECT EXISTS (
    SELECT 1
    FROM public.bodyshop_assignments ba, me, jc, role
    WHERE ba.is_active = true
      AND me.code <> ''
      AND (
        upper(trim(ba.job_card_number)) = jc.k
        OR EXISTS (
          SELECT 1
          FROM public.bodyshop_repair_cards rc
          WHERE upper(trim(rc.job_card_no)) = upper(trim(ba.job_card_number))
            AND upper(trim(coalesce(rc.reg_number, ''))) = jc.k
        )
        OR EXISTS (
          SELECT 1
          FROM public.bodyshop_repair_cards rc
          WHERE upper(trim(coalesce(rc.reg_number, ''))) = upper(trim(ba.job_card_number))
            AND upper(trim(rc.job_card_no)) = jc.k
        )
      )
      AND (
        (role.r = 'DENTOR' AND upper(trim(ba.dentor_employee_code)) = me.code)
        OR (role.r = 'DENTOR_HELPER' AND upper(trim(ba.dentor_helper_employee_code)) = me.code)
        OR (role.r = 'PAINTER' AND upper(trim(ba.painter_employee_code)) = me.code)
        OR (role.r = 'PAINTER_HELPER' AND upper(trim(ba.painter_helper_employee_code)) = me.code)
        OR (role.r = 'TECHNICIAN' AND upper(trim(ba.technician_employee_code)) = me.code)
        OR (role.r = 'RUBBING' AND upper(trim(ba.rubbing_employee_code)) = me.code)
        OR (role.r = 'FITTING_HELPER' AND upper(trim(ba.fitting_helper_employee_code)) = me.code)   -- DBL-0306
      )
  )
  OR EXISTS (
    SELECT 1
    FROM public.bodyshop_floor_support_assignments s, me, jc, role
    WHERE s.is_active = true
      AND me.code <> ''
      AND upper(trim(s.support_role)) = role.r
      AND upper(trim(s.employee_code)) = me.code
      AND (
        upper(trim(s.job_card_number)) = jc.k
        OR EXISTS (
          SELECT 1
          FROM public.bodyshop_repair_cards rc
          WHERE upper(trim(rc.job_card_no)) = upper(trim(s.job_card_number))
            AND upper(trim(coalesce(rc.reg_number, ''))) = jc.k
        )
        OR EXISTS (
          SELECT 1
          FROM public.bodyshop_repair_cards rc
          WHERE upper(trim(coalesce(rc.reg_number, ''))) = upper(trim(s.job_card_number))
            AND upper(trim(rc.job_card_no)) = jc.k
        )
      )
  );
$function$;

COMMIT;
