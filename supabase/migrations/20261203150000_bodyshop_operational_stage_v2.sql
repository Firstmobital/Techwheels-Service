-- BODYSHOP-QUEUE-RULES-v2: operational_stage column + activate rule version.
-- Full projection mutex + pointer sync extends recompute in a follow-up apply
-- after operator review (see sql_checks). Web/mobile resolve via shared TS until then.

ALTER TABLE public.bodyshop_repair_cards
  ADD COLUMN IF NOT EXISTS operational_stage smallint;

COMMENT ON COLUMN public.bodyshop_repair_cards.operational_stage IS
  'Canonical single operational stage (1-18). May be below current_stage until sync; BODYSHOP-QUEUE-RULES-v2.';

INSERT INTO public.bodyshop_stage_rule_versions (rule_version, notes, is_active, created_at)
VALUES (
  'BODYSHOP-QUEUE-RULES-v2',
  'Exclusive operational stage; earliest incomplete applicable; single worklist pending. Activate after recompute mutex migration.',
  false,
  now()
)
ON CONFLICT (rule_version) DO NOTHING;

-- Sync helper: callers pass resolved stage from application layer or future SQL resolver.
CREATE OR REPLACE FUNCTION public.bodyshop_apply_operational_stage(
  p_repair_card_id integer,
  p_operational_stage integer,
  p_source text DEFAULT 'apply_operational_stage'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
SET row_security TO off
AS $$
DECLARE
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_stage integer;
  v_prev integer;
BEGIN
  SELECT * INTO v_card FROM public.bodyshop_repair_cards WHERE id = p_repair_card_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'repair_card_not_found');
  END IF;

  IF lower(btrim(COALESCE(v_card.overall_status, ''))) <> 'active' THEN
    RETURN jsonb_build_object('ok', true, 'skipped', true, 'reason', 'not_active');
  END IF;

  v_stage := GREATEST(1, LEAST(18, COALESCE(p_operational_stage, 1)));
  v_prev := COALESCE(v_card.current_stage, 1);

  UPDATE public.bodyshop_repair_cards
  SET
    operational_stage = v_stage,
    current_stage = v_stage,
    current_stage_name = public.customer_bodyshop_stage_label(v_stage),
    updated_at = now()
  WHERE id = p_repair_card_id;

  IF v_prev IS DISTINCT FROM v_stage THEN
    INSERT INTO public.bodyshop_repair_card_stage_history (
      repair_card_id, from_stage, to_stage, source, reason, actor
    ) VALUES (
      p_repair_card_id,
      v_prev,
      v_stage,
      p_source,
      'operational_stage_v2_sync',
      auth.uid()
    );
  END IF;

  PERFORM public.recompute_bodyshop_stage_worklist_projection_for_card(
    p_repair_card_id, 1, 18, 'operational_stage_apply'
  );

  RETURN jsonb_build_object('ok', true, 'operational_stage', v_stage, 'from', v_prev);
END;
$$;

REVOKE ALL ON FUNCTION public.bodyshop_apply_operational_stage(integer, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bodyshop_apply_operational_stage(integer, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_apply_operational_stage(integer, integer, text) TO authenticated;