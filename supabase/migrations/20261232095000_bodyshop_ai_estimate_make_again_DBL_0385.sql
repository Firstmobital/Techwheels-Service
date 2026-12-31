-- DBL-0385: an estimate that was drafted or approved wrongly goes back to the photos and video, and the AI makes it again.
-- The approved version stays in bodyshop_ai_estimate_versions; the PDF on the car is replaced by the next approval.
-- Rollback: supabase/sql_checks/rollback/bodyshop_ai_estimate_make_again_rollback_DBL_0385.sql
SET LOCAL lock_timeout = '10s';

-- The work itself, without a check of the person. Not for users.
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_back_to_media(p_card_id integer, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates; k public.bodyshop_repair_cards;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('bodyshop_ai_estimate:' || p_card_id));
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE repair_card_id = p_card_id FOR UPDATE;
  IF e.id IS NULL OR e.status NOT IN ('draft', 'approved', 'done') THEN RETURN jsonb_build_object('ok', false, 'error', 'There is no estimate to make again.'); END IF;
  IF k.overall_status <> 'active' OR coalesce(k.step, 0) NOT BETWEEN 2 AND 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The car is too far on. The estimate can no longer be made again.'); END IF;
  UPDATE public.bodyshop_ai_estimates x SET status = 'needs_staff', staff_reason = p_reason, staff_note = NULL, wait_reason = NULL, ai_note = NULL,
         -- a wrong approved list must not lead the AI again; lines that were never approved stay as its reference
         lines = CASE WHEN v.same THEN '[]'::jsonb ELSE x.lines END, totals = CASE WHEN v.same THEN '{}'::jsonb ELSE x.totals END,
         attempts = greatest(least(x.attempts, 2), 1), rev = x.rev + 1, updated_at = now()
    FROM (SELECT EXISTS (SELECT 1 FROM public.bodyshop_ai_estimate_versions h WHERE h.estimate_id = e.id AND h.lines = e.lines) AS same) v
   WHERE x.id = e.id;
  PERFORM set_config('bodyshop.ai_estimate', '1', true);
  PERFORM set_config('bodyshop.step_manual', '1', true);
  PERFORM set_config('bodyshop.step_move_source', 'app', true);
  PERFORM set_config('bodyshop.step_move_reason', 'Estimate is made again', true);
  UPDATE public.bodyshop_repair_cards SET step = 2, estimated_amount = NULL, estimation_at = NULL, estimation_by = NULL, customer_approved = false WHERE id = k.id;
  PERFORM set_config('bodyshop.step_manual', '0', true);
  PERFORM set_config('bodyshop.step_move_reason', '', true);
  PERFORM set_config('bodyshop.ai_estimate', '0', true);
  IF k.step > 2 THEN
    INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
    VALUES (k.id, 2, 'moved_back', jsonb_build_object('from_step', k.step, 'to_step', 2, 'reason', 'Estimate is made again', 'reg_number', k.reg_number, 'job_card_no', k.job_card_no), auth.uid());
  END IF;
  RETURN jsonb_build_object('ok', true, 'from_step', k.step, 'step', 2);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_make_again(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_total numeric;
BEGIN
  SELECT (totals->>'total')::numeric INTO v_total FROM public.bodyshop_ai_estimates WHERE repair_card_id = p_card_id;
  IF NOT coalesce(public.bodyshop_ai_estimate_can_approve(p_card_id, coalesce(v_total, 0)), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a person who can approve this estimate can have it made again.'); END IF;
  RETURN public.bodyshop_ai_estimate_back_to_media(p_card_id, 'Take the photos and the video again where needed. Then send it to the AI again.');
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_ai_estimate_back_to_media(integer, text), public.bodyshop_ai_estimate_make_again(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_ai_estimate_make_again(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_ai_estimate_back_to_media(integer, text), public.bodyshop_ai_estimate_make_again(integer) TO service_role;
