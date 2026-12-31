-- DBL-0336 Two rules of the owner (29 Dec 2026) for every AI estimate, EV and PV:
--   1. Consumables: one fixed line. The rest of the quote (with GST) below Rs. 70,000: Rs. 5,000; from Rs. 70,000: Rs. 10,000.
--      Before GST. The database adds it, so an employee cannot forget it. The amounts are settings.
--   2. Every replaced part has its remove and refit labour. The tool save_estimate_draft checks it; here only the instructions.
BEGIN;

ALTER TABLE public.bodyshop_ai_estimate_settings
  ADD COLUMN IF NOT EXISTS consumables_limit numeric NOT NULL DEFAULT 70000 CHECK (consumables_limit >= 0),
  ADD COLUMN IF NOT EXISTS consumables_below numeric NOT NULL DEFAULT 5000 CHECK (consumables_below > 0),
  ADD COLUMN IF NOT EXISTS consumables_from  numeric NOT NULL DEFAULT 10000 CHECK (consumables_from > 0);

-- p_add true (draft of the AI): the line replaces any "Consumables" line of the employee. Clips and sealant with their own name stay.
-- p_add false (staff save): only a line that nobody changed or removed follows the new total.
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_consumables(p_lines jsonb, p_add boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.bodyshop_ai_estimate_settings; v_rest jsonb; v_line jsonb; v_low boolean;
BEGIN
  IF NOT p_add AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x WHERE x->>'id' = 'consumables' AND x->>'changed_by' IS NULL) THEN RETURN p_lines; END IF;
  SELECT * INTO s FROM public.bodyshop_ai_estimate_settings WHERE id = 1;
  SELECT coalesce(jsonb_agg(x ORDER BY n), '[]'::jsonb) INTO v_rest FROM jsonb_array_elements(p_lines) WITH ORDINALITY t(x, n)
   WHERE NOT (x->>'id' = 'consumables' OR (p_add AND x->>'kind' = 'consumable' AND (coalesce(x->>'labour_code', '') = 'OTFIT' OR x->>'description' ~* '^\s*consumables?\s*$')));
  v_low := (public.bodyshop_ai_estimate_totals(v_rest)->>'total')::numeric < s.consumables_limit;
  v_line := public.bodyshop_ai_estimate_lines(jsonb_build_array(jsonb_build_object('id', 'consumables', 'section', 'visible', 'kind', 'consumable',
    'labour_code', 'OTFIT', 'description', 'Consumables', 'qty', 1, 'gst_pct', 18, 'rate', CASE WHEN v_low THEN s.consumables_below ELSE s.consumables_from END,
    'rate_source', 'Fixed amount: rest of the quote ' || CASE WHEN v_low THEN 'below' ELSE 'from' END || ' Rs. ' || to_char(s.consumables_limit, 'FM99,99,999'),
    'evidence', 'Fixed for every AI estimate')), NULL, 'ai');
  RETURN v_rest || v_line;
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_ai_estimate_consumables(jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_ai_estimate_consumables(jsonb, boolean) TO service_role;

-- as in DBL-0328, plus the Consumables line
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
  v := public.bodyshop_ai_estimate_consumables(v, true);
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
  v := public.bodyshop_ai_estimate_consumables(v, false);
  UPDATE public.bodyshop_ai_estimates SET lines = v, totals = public.bodyshop_ai_estimate_totals(v), rev = rev + 1, updated_at = now() WHERE id = e.id RETURNING * INTO e;
  RETURN jsonb_build_object('ok', true, 'rev', e.rev, 'lines', e.lines, 'totals', e.totals);
EXCEPTION WHEN invalid_parameter_value THEN RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
END $$;

DO $do$
DECLARE
  v text;
  v_pairs text[] := ARRAY[ -- employee, old text, new text
    ['e7a0c0de-0329-4000-a000-000000000001', $a$- Labour: one line for each job.$a$, $a$- Labour: every part you replace, visible or possible (also brackets and carriers behind the bumper), gets its own remove and refit (R/R) labour line; fitted_by on the part names it. One line for each job.$a$],
    ['e7a0c0de-0329-4000-a000-000000000001', $a$- Sealant, adhesive, clips by the kilo: kind consumable.$a$, $a$- The fixed Consumables amount is added by the system; do not add it. Sealant, adhesive, clips by the kilo: kind consumable.$a$],
    ['e7a0c0de-0330-4000-a000-000000000001', $a$- One line for each part, and one line for each job.$a$, $a$- One line for each part, and one line for each job. Every part you replace, visible or possible (also brackets), has its own remove and refit labour line; fitted_by on the part names it.$a$],
    ['e7a0c0de-0330-4000-a000-000000000001', $a$- kind consumable: always exactly one line "Consumables", labour_code OTFIT, section visible, qty 1, gst_pct 18, rate null. The owner gives the amount.$a$, $a$- The fixed Consumables amount is added by the system; do not add it.$a$],
    ['e7a0c0de-0329-4000-a000-000000000001', $a$ Do not add a job already included in another code (547001 includes the bumper).$a$, $a$ Take the job of the part alone, not one that includes another part (547001 includes the bumper).$a$],
    ['e7a0c0de-0329-4000-a000-000000000001', $a$- Never the same work twice.$a$, $a$- Never the same work twice (the own line of each replaced part is not "twice").$a$],
    ['e7a0c0de-0330-4000-a000-000000000001', $a$taking a part off when its replacement job is there already.$a$, $a$taking the same part off twice. The own line of each replaced part is not "twice".$a$]
  ];
BEGIN
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = v_pairs[i][1]::uuid FOR UPDATE;
    CONTINUE WHEN v IS NULL OR position(v_pairs[i][3] IN v) > 0; -- not installed here, or already done
    IF position(v_pairs[i][2] IN v) = 0 THEN RAISE EXCEPTION 'The instructions were changed by hand; text % not found', i; END IF;
    v := replace(v, v_pairs[i][2], v_pairs[i][3]);
    IF length(v) > 8000 THEN RAISE EXCEPTION 'The instructions are too long: %', length(v); END IF;
    UPDATE public.ai_control_agent_registry SET instructions = v WHERE id = v_pairs[i][1]::uuid;
  END LOOP;
END $do$;

COMMIT;
