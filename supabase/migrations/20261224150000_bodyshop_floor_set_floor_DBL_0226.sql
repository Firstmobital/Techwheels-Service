-- DBL-0226. Floor car page: let the floor team set or change the physical floor (Floor 2 / Floor 3).
--
-- The car page showed "Floor: Not set" as plain text with no way to fix it. Floor staff usually
-- cannot update bodyshop_repair_cards directly (that needs the repair module), so this adds a
-- floor action in the same pattern as bodyshop_floor_set_damage_size: SECURITY DEFINER, same
-- rights check (bodyshop_floor_row_for_edit), one history line.
-- Sets bodyshop_floor_since_at only when it is empty (same rule as "Send to floor").
-- The existing trigger bodyshop_block_floor_until_customer_approved still applies: if the customer
-- has not approved the survey copy, the change is refused with a clear message (not an exception).
-- New function only; no table, column or data change.
--
-- Rollback: REVOKE EXECUTE / drop public.bodyshop_floor_set_floor(integer, text).

CREATE OR REPLACE FUNCTION public.bodyshop_floor_set_floor(p_card_id integer, p_floor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  v_floor text := CASE upper(replace(btrim(coalesce(p_floor, '')), ' ', ''))
                    WHEN 'FLOOR2' THEN 'Floor 2' WHEN 'F2' THEN 'Floor 2' WHEN '2' THEN 'Floor 2'
                    WHEN 'FLOOR3' THEN 'Floor 3' WHEN 'F3' THEN 'Floor 3' WHEN '3' THEN 'Floor 3' END;
  v_old text;
BEGIN
  IF v_floor IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Choose Floor 2 or Floor 3.'); END IF;
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, false);
  IF r.o_error IS NOT NULL AND r.o_error <> 'No team assigned yet.' THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  SELECT bodyshop_floor INTO v_old FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF v_old IS NOT DISTINCT FROM v_floor THEN RETURN jsonb_build_object('ok', true); END IF;
  BEGIN
    UPDATE public.bodyshop_repair_cards
       SET bodyshop_floor = v_floor,
           bodyshop_floor_since_at = coalesce(bodyshop_floor_since_at, now())
     WHERE id = p_card_id;
  EXCEPTION WHEN check_violation THEN
    -- e.g. bodyshop_block_floor_until_customer_approved: the customer has not approved the survey copy yet.
    RETURN jsonb_build_object('ok', false, 'error', SQLERRM || '. Ask the advisor to get the customer''s approval in the customer app first.');
  END;
  INSERT INTO public.bodyshop_floor_history (repair_card_id, job_key, what, source, actor_code)
  VALUES (p_card_id, 'assign', 'Floor: ' || coalesce(nullif(btrim(v_old), ''), 'not set') || ' → ' || v_floor, 'edited',
          nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''));
  RETURN jsonb_build_object('ok', true);
END $function$;

REVOKE ALL ON FUNCTION public.bodyshop_floor_set_floor(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_set_floor(integer, text) TO authenticated, service_role;
