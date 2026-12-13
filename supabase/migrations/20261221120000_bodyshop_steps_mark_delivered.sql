-- Repair Tracker: "Mark delivered" after step 9.
-- bodyshop_move_step() stops at the last step ("Mark the car delivered"); this does that.
-- Same checks as moving forward: card visible to the caller (runs as the caller, so card RLS
-- applies), card-modify right, step owner or manager, active, at step 9, and nothing left in
-- the step 9 checklist. Only overall_status and delivered_at change: the old stage write-guard
-- lets both through at any stage.

CREATE OR REPLACE FUNCTION public.bodyshop_mark_delivered(p_card_id integer, p_source text DEFAULT 'web')
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  c public.bodyshop_step_config;
  k public.bodyshop_repair_cards;
  v_owner text[];
  v_missing jsonb;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  IF NOT public.has_module_modify('bodyshop_repair') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF k.overall_status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This repair is not active.');
  END IF;
  IF k.step IS DISTINCT FROM 9::smallint THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The car must be at step 9 to be delivered.');
  END IF;
  SELECT owner_roles INTO v_owner FROM public.bodyshop_step_settings WHERE step = 9;
  IF c.owner_check AND NOT public.bodyshop_is_step_manager()
     AND NOT (public.bodyshop_my_step_roles() && coalesce(v_owner, '{}')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only the step owner or a manager can deliver this car.');
  END IF;
  v_missing := public.bodyshop_step_missing_for_card(k, 9);
  IF jsonb_array_length(v_missing) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', jsonb_array_length(v_missing) || ' items left to tick', 'missing', v_missing, 'step', 9);
  END IF;

  UPDATE public.bodyshop_repair_cards
     SET overall_status = 'delivered',
         delivered_at = now(),
         updated_at = now()
   WHERE id = k.id;

  RETURN jsonb_build_object('ok', true, 'delivered_at', now(),
                            'source', CASE WHEN p_source IN ('app', 'web') THEN p_source ELSE 'web' END);
END $function$;

REVOKE ALL ON FUNCTION public.bodyshop_mark_delivered(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_mark_delivered(integer, text) TO authenticated;
