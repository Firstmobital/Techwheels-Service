-- DBL-0389: a full estimate is never replaced by its last few lines.
-- RJ45CT3980, 31 Dec 2026: a list of 102 lines was refused, the AI lost it and saved 3 lines, and those were approved.
-- The database now compares each draft with the earlier draft of the car and with the lists this task tried to save.
-- Rollback: supabase/sql_checks/rollback/bodyshop_ai_estimate_no_short_draft_rollback_DBL_0389.sql
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_save_draft(p_task_id uuid, p_lines jsonb, p_note text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE e public.bodyshop_ai_estimates; v jsonb; v_most integer;
BEGIN
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE task_id = p_task_id FOR UPDATE;
  IF NOT FOUND OR e.status NOT IN ('queued', 'working') THEN RETURN jsonb_build_object('ok', false, 'error', 'This estimate is no longer open for the AI. Stop here.'); END IF;
  v := public.bodyshop_ai_estimate_lines(p_lines, NULL, 'ai');
  -- the longest list so far: the earlier draft, or a list of this task that was refused
  SELECT greatest(jsonb_array_length(coalesce(e.lines, '[]'::jsonb)), coalesce(max(substring(a.summary FROM '\((\d{1,4}) lines\)')::integer), 0)) INTO v_most
    FROM public.ai_os_activity a WHERE a.entity_type = 'task' AND a.entity_id = p_task_id::text AND a.action = 'tool.called' AND a.summary LIKE 'save_estimate_draft:%';
  IF v_most >= 8 AND jsonb_array_length(v) * 2 < v_most THEN
    RETURN jsonb_build_object('ok', false, 'error', format('You sent only %s lines, but an earlier list of this car had %s. Send the complete list with every part, labour and paint line. '
      || 'If the short list is really complete, use estimate_needs_staff and say so.', jsonb_array_length(v), v_most)); END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v) x WHERE x->>'section' = 'visible') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'At least one line must be visible damage. If there is none, tell staff.'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v) x WHERE x->>'rate' IS NOT NULL AND x->>'rate_source' IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Every rate needs its rate_source. No source: leave the rate empty.'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v) x WHERE x->>'evidence' IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Every line needs evidence: the photo no. or video time that shows it.'); END IF;
  v := public.bodyshop_ai_estimate_consumables(v, true);
  UPDATE public.bodyshop_ai_estimates SET status = 'draft', lines = v, totals = public.bodyshop_ai_estimate_totals(v), ai_note = nullif(left(btrim(p_note), 1000), ''),
         staff_reason = NULL, rev = rev + 1, updated_at = now() WHERE id = e.id RETURNING * INTO e;
  PERFORM public.bodyshop_ai_estimate_alert(e.id, 'draft');
  RETURN jsonb_build_object('ok', true, 'totals', e.totals);
EXCEPTION WHEN invalid_parameter_value THEN RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
END $function$;
