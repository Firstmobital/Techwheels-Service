-- Pre-billing waiver + billing recorded: operational stage is never 1–14 (fixes 18→1 ping-pong).

CREATE OR REPLACE FUNCTION public.bodyshop_resolve_operational_stage(p_card public.bodyshop_repair_cards)
RETURNS integer
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_has_km boolean := false;
  v_photo_count integer := 0;
  v_floor_completed boolean := false;
  v_jc text;
  v_s integer;
  v_qc text;
BEGIN
  IF lower(btrim(COALESCE(p_card.overall_status, ''))) <> 'active' THEN
    RETURN GREATEST(1, LEAST(18, COALESCE(p_card.operational_stage, p_card.current_stage, 1)));
  END IF;

  IF p_card.reception_entry_id IS NOT NULL THEN
    SELECT COALESCE(s.km_reading, 0) > 0
    INTO v_has_km
    FROM public.service_reception_entries s
    WHERE s.id = p_card.reception_entry_id;
  END IF;

  IF p_card.reception_entry_id IS NOT NULL THEN
    SELECT count(*)::int INTO v_photo_count
    FROM public.bodyshop_intake_vehicle_photos ph
    WHERE ph.reception_entry_id = p_card.reception_entry_id;
  END IF;

  v_jc := upper(btrim(COALESCE(p_card.job_card_no, '')));
  v_floor_completed :=
    lower(btrim(COALESCE(p_card.floor_status, ''))) = 'completed'
    OR EXISTS (
      SELECT 1
      FROM public.bodyshop_assignments ba
      WHERE ba.is_active = true
        AND ba.bs_floor_completed_at IS NOT NULL
        AND (
          ba.repair_card_id = p_card.id
          OR (
            ba.repair_card_id IS NULL
            AND v_jc <> ''
            AND upper(btrim(COALESCE(ba.job_card_number, ''))) = v_jc
          )
        )
    );

  v_qc := lower(btrim(COALESCE(p_card.qc_status, '')));
  IF v_qc = 'fail' AND p_card.pre_billing_stages_waived_at IS NULL THEN
    IF public.bodyshop_v2_stage_applicable(12, p_card)
      AND NOT public.bodyshop_v2_stage_done(12, p_card, v_has_km, v_photo_count, v_floor_completed) THEN
      RETURN 12;
    END IF;
    RETURN 11;
  END IF;

  IF p_card.pre_billing_stages_waived_at IS NOT NULL
     AND public.bodyshop_billing_recorded_for_waiver(p_card.billed_amount, p_card.parts_entry_status) THEN
    FOR v_s IN 15..18 LOOP
      IF NOT public.bodyshop_v2_stage_applicable(v_s, p_card) THEN
        CONTINUE;
      END IF;
      IF NOT public.bodyshop_v2_stage_done(v_s, p_card, v_has_km, v_photo_count, v_floor_completed) THEN
        RETURN v_s;
      END IF;
    END LOOP;
    RETURN 18;
  END IF;

  FOR v_s IN 1..18 LOOP
    IF NOT public.bodyshop_v2_stage_applicable(v_s, p_card) THEN
      CONTINUE;
    END IF;
    IF NOT public.bodyshop_v2_stage_done(v_s, p_card, v_has_km, v_photo_count, v_floor_completed) THEN
      IF public.bodyshop_v2_stage_applicable(12, p_card)
        AND NOT public.bodyshop_v2_stage_done(11, p_card, v_has_km, v_photo_count, v_floor_completed)
        AND NOT public.bodyshop_v2_stage_done(12, p_card, v_has_km, v_photo_count, v_floor_completed) THEN
        RETURN 12;
      END IF;
      RETURN v_s;
    END IF;
  END LOOP;

  RETURN 18;
END;
$$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT id
    FROM public.bodyshop_repair_cards
    WHERE pre_billing_stages_waived_at IS NOT NULL
      AND lower(btrim(coalesce(overall_status, 'active'))) = 'active'
      AND public.bodyshop_billing_recorded_for_waiver(billed_amount, parts_entry_status)
  LOOP
    PERFORM public.bodyshop_apply_operational_stage(r.id, NULL, 'waiver_never_floor_resolve');
  END LOOP;
END;
$$;