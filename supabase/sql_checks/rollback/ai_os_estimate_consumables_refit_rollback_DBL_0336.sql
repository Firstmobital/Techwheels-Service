-- Rollback of DBL-0336: no fixed Consumables line, and the earlier instructions. Lines already in an estimate stay.
BEGIN;
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_save_draft(p_task_id uuid, p_lines jsonb, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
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
  UPDATE public.bodyshop_ai_estimates SET status = 'draft', lines = v, totals = public.bodyshop_ai_estimate_totals(v), ai_note = nullif(left(btrim(p_note), 1000), ''),
         staff_reason = NULL, rev = rev + 1, updated_at = now() WHERE id = e.id RETURNING * INTO e;
  PERFORM public.bodyshop_ai_estimate_alert(e.id, 'draft');
  RETURN jsonb_build_object('ok', true, 'totals', e.totals);
EXCEPTION WHEN invalid_parameter_value THEN RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_save_lines(p_card_id integer, p_rev integer, p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates; v jsonb;
BEGIN
  IF NOT public.bodyshop_ai_estimate_can_edit(p_card_id) THEN RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change this car.'); END IF;
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE repair_card_id = p_card_id FOR UPDATE;
  IF e.status IS DISTINCT FROM 'draft' THEN RETURN jsonb_build_object('ok', false, 'error', 'This estimate can no longer be changed here.'); END IF;
  IF e.rev IS DISTINCT FROM p_rev THEN RETURN jsonb_build_object('ok', false, 'code', 'changed', 'error', 'Someone else changed this estimate. It is loaded again; make your change once more.'); END IF;
  v := public.bodyshop_ai_estimate_lines(p_lines, e.lines, public.bodyshop_ai_estimate_my_name());
  UPDATE public.bodyshop_ai_estimates SET lines = v, totals = public.bodyshop_ai_estimate_totals(v), rev = rev + 1, updated_at = now() WHERE id = e.id RETURNING * INTO e;
  RETURN jsonb_build_object('ok', true, 'rev', e.rev, 'lines', e.lines, 'totals', e.totals);
EXCEPTION WHEN invalid_parameter_value THEN RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
END $$;

DROP FUNCTION IF EXISTS public.bodyshop_ai_estimate_consumables(jsonb, boolean);
ALTER TABLE public.bodyshop_ai_estimate_settings DROP COLUMN IF EXISTS consumables_limit, DROP COLUMN IF EXISTS consumables_below, DROP COLUMN IF EXISTS consumables_from;
DO $do$
DECLARE
  v text;
  v_pairs text[] := ARRAY[ -- employee, old text, new text
    ['e7a0c0de-0329-4000-a000-000000000001', $a$- Labour: every part you replace, visible or possible (also brackets and carriers behind the bumper), gets its own remove and refit (R/R) labour line; fitted_by on the part names it. One line for each job.$a$, $a$- Labour: one line for each job.$a$],
    ['e7a0c0de-0329-4000-a000-000000000001', $a$- The fixed Consumables amount is added by the system; do not add it. Sealant, adhesive, clips by the kilo: kind consumable.$a$, $a$- Sealant, adhesive, clips by the kilo: kind consumable.$a$],
    ['e7a0c0de-0330-4000-a000-000000000001', $a$- One line for each part, and one line for each job. Every part you replace, visible or possible (also brackets), has its own remove and refit labour line; fitted_by on the part names it.$a$, $a$- One line for each part, and one line for each job.$a$],
    ['e7a0c0de-0330-4000-a000-000000000001', $a$- The fixed Consumables amount is added by the system; do not add it.$a$, $a$- kind consumable: always exactly one line "Consumables", labour_code OTFIT, section visible, qty 1, gst_pct 18, rate null. The owner gives the amount.$a$],
    ['e7a0c0de-0329-4000-a000-000000000001', $a$ Take the job of the part alone, not one that includes another part (547001 includes the bumper).$a$, $a$ Do not add a job already included in another code (547001 includes the bumper).$a$],
    ['e7a0c0de-0329-4000-a000-000000000001', $a$- Never the same work twice (the own line of each replaced part is not "twice").$a$, $a$- Never the same work twice.$a$],
    ['e7a0c0de-0330-4000-a000-000000000001', $a$taking the same part off twice. The own line of each replaced part is not "twice".$a$, $a$taking a part off when its replacement job is there already.$a$]
  ];
BEGIN
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = v_pairs[i][1]::uuid FOR UPDATE;
    CONTINUE WHEN v IS NULL OR position(v_pairs[i][2] IN v) = 0; -- not installed here, or already back
    v := replace(v, v_pairs[i][2], v_pairs[i][3]);
    UPDATE public.ai_control_agent_registry SET instructions = v WHERE id = v_pairs[i][1]::uuid;
  END LOOP;
END $do$;
COMMIT;
