-- DBL-0189 — Admin-only undo cancel: restore overall_status so DMS gap / tracker logic sees the card again.

CREATE OR REPLACE FUNCTION public.bodyshop_admin_restore_cancelled_repair(p_repair_card_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
SET row_security TO off
AS $$
DECLARE
  v_actor text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_next_status text;
  v_apply jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: admin restore cancelled repair'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_card FROM public.bodyshop_repair_cards WHERE id = p_repair_card_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'repair_card_not_found');
  END IF;

  IF lower(btrim(coalesce(v_card.overall_status, ''))) <> 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'card_not_cancelled');
  END IF;

  v_next_status := 'active';
  IF v_card.delivered_at IS NOT NULL
     OR lower(btrim(coalesce(v_card.delivery_status, ''))) IN ('delivered', 'done', 'completed') THEN
    v_next_status := 'delivered';
  END IF;

  UPDATE public.bodyshop_repair_cards
  SET
    overall_status = v_next_status,
    updated_at = now()
  WHERE id = v_card.id;

  INSERT INTO public.bodyshop_repair_card_stage_history (
    repair_card_id, from_stage, to_stage, source, reason, actor
  ) VALUES (
    v_card.id,
    v_card.current_stage,
    v_card.current_stage,
    'admin_restore_cancelled',
    format('overall_status: cancelled → %s (by %s)', v_next_status, coalesce(nullif(v_actor, ''), 'admin')),
    auth.uid()
  );

  v_apply := public.bodyshop_apply_operational_stage(v_card.id, NULL, 'admin_restore_cancelled');

  RETURN jsonb_build_object(
    'ok', true,
    'repair_card_id', v_card.id,
    'job_card_no', v_card.job_card_no,
    'overall_status', v_next_status,
    'restored_by', nullif(v_actor, ''),
    'operational_sync', v_apply
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bodyshop_admin_restore_cancelled_repair(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bodyshop_admin_restore_cancelled_repair(integer) TO authenticated;

COMMENT ON FUNCTION public.bodyshop_admin_restore_cancelled_repair(integer) IS
  'Admin: undo cancel — set overall_status back to active (or delivered if delivery facts exist); re-runs operational sync and DMS/insurance triggers on status change.';