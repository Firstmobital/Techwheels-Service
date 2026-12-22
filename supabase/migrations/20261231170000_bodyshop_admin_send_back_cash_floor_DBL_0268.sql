-- DBL-0268.
-- 1. bodyshop_block_floor_until_customer_approved: the survey copy approval is asked only of insurance cars.
-- 2. New bodyshop_admin_send_back(card, step, reason): an admin sends an active car back to any earlier step it uses.
--    A reason is required; logged and alerted like a normal step back. Papers, floor work and QC are kept as they are.
-- Functions only; no table, column or data change.
-- Rollback: supabase/sql_checks/rollback/bodyshop_admin_send_back_cash_floor_rollback_DBL_0268.sql

CREATE OR REPLACE FUNCTION public.bodyshop_block_floor_until_customer_approved()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_new_floor text := btrim(COALESCE(NEW.bodyshop_floor, ''));
  v_old_floor text := btrim(COALESCE(OLD.bodyshop_floor, ''));
  v_customer text := lower(btrim(COALESCE(NEW.customer_survey_approval_status, '')));
  v_survey text := lower(btrim(COALESCE(NEW.survey_status, '')));
  v_has_doc boolean := false;
BEGIN
  IF v_new_floor NOT IN ('Floor 2', 'Floor 3') THEN
    RETURN NEW;
  END IF;

  IF v_new_floor = v_old_floor THEN
    RETURN NEW;
  END IF;

  -- DBL-0268: only insurance cars have a survey copy to approve. A cash / FOC car whose survey was marked approved
  -- was refused, with nothing the customer could approve.
  IF coalesce(NEW.payment_type, 'insurance') <> 'insurance' THEN
    RETURN NEW;
  END IF;

  IF v_customer = 'approved' THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.bodyshop_repair_card_documents d
    WHERE d.repair_card_id = NEW.id
      AND d.doc_key = 'doc_survey_approval'
  ) INTO v_has_doc;

  IF v_has_doc OR v_survey = 'approved' OR v_customer IN ('pending', 'rejected') THEN
    RAISE EXCEPTION 'Customer must approve the survey document before this vehicle can go to the floor'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_admin_send_back(p_card_id integer, p_to_step integer, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_reason text := btrim(coalesce(p_reason, ''));
BEGIN
  IF NOT public.is_admin() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only an admin can send a car back to any step.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF k.overall_status <> 'active' THEN RETURN jsonb_build_object('ok', false, 'error', 'This repair is not active.'); END IF;
  IF length(v_reason) < 3 THEN RETURN jsonb_build_object('ok', false, 'error', 'Write a reason for sending it back.'); END IF;
  IF p_to_step IS NULL OR p_to_step < 1 OR p_to_step >= coalesce(k.step, 1) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose a step before the one the car is on now.');
  END IF;
  IF NOT public.bodyshop_step_applies(p_to_step, k.payment_type) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This car does not use that step.');
  END IF;

  -- same markers, move log and team alert as bodyshop_move_step(..., 'back')
  PERFORM set_config('bodyshop.step_manual', '1', true);
  PERFORM set_config('bodyshop.step_move_source', 'web', true);
  PERFORM set_config('bodyshop.step_move_reason', v_reason, true);
  UPDATE public.bodyshop_repair_cards SET step = p_to_step WHERE id = k.id;
  PERFORM set_config('bodyshop.step_manual', '0', true);
  PERFORM set_config('bodyshop.step_move_reason', '', true);
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (k.id, p_to_step, 'moved_back',
          jsonb_build_object('from_step', k.step, 'to_step', p_to_step, 'reason', v_reason,
                             'reg_number', k.reg_number, 'job_card_no', k.job_card_no), auth.uid());
  RETURN jsonb_build_object('ok', true, 'from_step', k.step, 'step', p_to_step);
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_admin_send_back(integer, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_admin_send_back(integer, integer, text) TO authenticated, service_role;
