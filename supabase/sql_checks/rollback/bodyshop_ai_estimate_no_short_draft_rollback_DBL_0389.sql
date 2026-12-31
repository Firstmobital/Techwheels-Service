-- Rollback of DBL-0389: the text of DBL-0336 back, without the check of the length.
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_save_draft(p_task_id uuid, p_lines jsonb, p_note text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE e public.bodyshop_ai_estimates; v jsonb;
BEGIN
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE task_id = p_task_id FOR UPDATE;
  IF NOT FOUND OR e.status NOT IN ('queued', 'working') THEN RETURN jsonb_build_object('ok', false, 'error', 'This estimate is no longer open for the AI. Stop here.'); END IF;
  v := public.bodyshop_ai_estimate_lines(p_lines, NULL, 'ai');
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
