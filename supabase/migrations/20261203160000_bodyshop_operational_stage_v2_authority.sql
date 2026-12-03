-- BODYSHOP-QUEUE-RULES-v2 authority: SQL resolver, exclusive projection, reconcile sync, v2 activation, backfill.
-- Requires 20261203150000 (operational_stage column). Pair with sql_checks/20261203160000_*.

-- ── 1) Effective stage for customer portal ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.customer_bodyshop_effective_stage(p_card public.bodyshop_repair_cards)
RETURNS integer
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  RETURN GREATEST(
    1,
    LEAST(
      18,
      COALESCE(
        NULLIF(p_card.operational_stage, 0),
        NULLIF(p_card.current_stage, 0),
        1
      )
    )
  );
END;
$$;

-- ── 2) Additional approval parse (shared by stage 11/12/applicable) ─────────────
CREATE OR REPLACE FUNCTION public.bodyshop_v2_aa_state(
  p_card public.bodyshop_repair_cards,
  OUT requested boolean,
  OUT done boolean
)
RETURNS record
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_aa_text text;
  v_aa jsonb;
  v_part_count integer := 0;
  v_pending integer := 0;
  v_legacy_status text := 'pending';
  v_idx integer;
  v_st text;
BEGIN
  requested := false;
  done := true;
  v_aa_text := btrim(COALESCE(p_card.additional_approval, ''));
  IF v_aa_text = '' THEN RETURN; END IF;
  BEGIN
    v_aa := v_aa_text::jsonb;
    IF jsonb_typeof(v_aa #> '{request,parts}') = 'array' THEN
      v_part_count := jsonb_array_length(v_aa #> '{request,parts}');
    END IF;
    IF v_part_count = 0 AND (
      btrim(COALESCE(v_aa #>> '{request,part_no}', '')) <> ''
      OR btrim(COALESCE(v_aa #>> '{request,part_description}', '')) <> ''
    ) THEN
      v_part_count := 1;
    END IF;
    requested := v_part_count > 0;
    IF requested THEN
      v_legacy_status := lower(btrim(COALESCE(v_aa #>> '{decision,status}', 'pending')));
      IF jsonb_typeof(v_aa #> '{decision,parts}') = 'array' THEN
        FOR v_idx IN 0..(v_part_count - 1) LOOP
          v_st := lower(btrim(COALESCE(v_aa #> '{decision,parts}' -> v_idx ->> 'status', v_legacy_status)));
          IF v_st IN ('', 'pending') THEN v_pending := v_pending + 1; END IF;
        END LOOP;
      ELSIF v_legacy_status = 'pending' THEN
        v_pending := v_part_count;
      END IF;
      done := v_pending = 0;
    ELSE
      v_st := lower(btrim(COALESCE(v_aa #>> '{decision,status}', '')));
      IF v_st IN ('approved', 'rejected') THEN
        requested := true;
        done := true;
      ELSIF v_st = 'pending' THEN
        requested := true;
        done := false;
      END IF;
    END IF;
  EXCEPTION WHEN others THEN
    requested := true;
    done := false;
  END;
END;
$$;

-- ── 3) Evidence predicate per stage (mirrors src/lib/bodyshopOperationalStage.ts) ─
CREATE OR REPLACE FUNCTION public.bodyshop_v2_stage_done(
  p_stage integer,
  p_card public.bodyshop_repair_cards,
  p_has_km boolean,
  p_intake_photo_count integer,
  p_floor_completed boolean
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_ct text;
  v_no_docs boolean;
  v_jc text;
  v_reg text;
  v_survey_status text;
  v_hold_ok boolean;
  v_floor_assigned boolean;
  v_manager_ok boolean;
  v_survey_approved boolean;
  v_survey_evidence boolean;
  v_parts_finalized boolean := false;
  v_aa_requested boolean := false;
  v_aa_done boolean := true;
  v_aa_state record;
  v_qc text;
  v_ri text;
BEGIN
  IF p_card.pre_billing_stages_waived_at IS NOT NULL AND p_stage BETWEEN 1 AND 14 THEN
    RETURN true;
  END IF;

  v_ct := lower(btrim(COALESCE(p_card.customer_type, '')));
  v_no_docs := v_ct IN ('cash', 'foc');

  IF p_stage = 1 THEN
    RETURN v_ct IN ('individual', 'firm', 'cash', 'foc') AND COALESCE(p_has_km, false);
  ELSIF p_stage = 2 THEN
    RETURN COALESCE(p_intake_photo_count, 0) > 0;
  ELSIF p_stage = 3 THEN
    v_jc := upper(btrim(COALESCE(p_card.job_card_no, '')));
    v_reg := upper(btrim(COALESCE(p_card.reg_number, '')));
    RETURN v_jc <> '' AND (v_reg = '' OR v_jc <> v_reg);
  ELSIF p_stage = 4 THEN
    RETURN p_card.customer_group_wa_sent_at IS NOT NULL;
  ELSIF p_stage = 5 THEN
    IF v_no_docs THEN RETURN true; END IF;
    IF v_ct NOT IN ('individual', 'firm', 'cash', 'foc') THEN RETURN false; END IF;
  IF v_ct = 'individual' THEN
      RETURN COALESCE(p_card.doc_claim_form, false)
        AND COALESCE(p_card.doc_rc, false)
        AND COALESCE(p_card.doc_insurance, false)
        AND COALESCE(p_card.doc_dl, false)
        AND COALESCE(p_card.doc_aadhaar, false)
        AND COALESCE(p_card.doc_pan, false);
    ELSIF v_ct = 'firm' THEN
      RETURN COALESCE(p_card.doc_claim_form, false)
        AND COALESCE(p_card.doc_rc, false)
        AND COALESCE(p_card.doc_insurance, false)
        AND COALESCE(p_card.doc_dl, false)
        AND COALESCE(p_card.doc_aadhaar, false)
        AND COALESCE(p_card.doc_pan, false)
        AND COALESCE(p_card.doc_gst, false)
        AND COALESCE(p_card.doc_company_pan, false)
        AND COALESCE(p_card.doc_bank_detail, false);
    END IF;
    RETURN false;
  ELSIF p_stage = 6 THEN
    RETURN COALESCE(p_card.estimated_amount, 0) > 0;
  ELSIF p_stage = 7 THEN
    RETURN btrim(COALESCE(p_card.estimation_approved_by, '')) <> '';
  ELSIF p_stage = 8 THEN
    IF v_ct IN ('cash', 'foc') THEN RETURN true; END IF;
    RETURN btrim(COALESCE(p_card.claim_intimation_no, '')) <> '';
  ELSIF p_stage = 9 THEN
    v_survey_status := lower(btrim(COALESCE(p_card.survey_status, '')));
    v_hold_ok := v_survey_status <> 'hold' OR btrim(COALESCE(p_card.survey_hold_reason, '')) <> '';
    v_floor_assigned := lower(btrim(COALESCE(p_card.bodyshop_floor, ''))) IN ('floor 2', 'floor 3');
    v_manager_ok :=
      lower(btrim(COALESCE(p_card.bodyshop_survey_manager_verify_status, ''))) = 'verified'
      OR v_floor_assigned;
    RETURN p_card.survey_date IS NOT NULL
      AND v_survey_status IN ('hold', 'approved')
      AND v_hold_ok
      AND v_manager_ok
      AND v_floor_assigned;
  ELSIF p_stage = 10 THEN
    v_survey_approved := lower(btrim(COALESCE(p_card.survey_status, ''))) = 'approved';
    v_survey_evidence :=
      COALESCE(p_card.doc_survey_approval, false)
      OR lower(btrim(COALESCE(p_card.customer_survey_approval_status, ''))) = 'approved'
      OR EXISTS (
        SELECT 1 FROM public.bodyshop_repair_card_documents d
        WHERE d.repair_card_id = p_card.id AND d.doc_key = 'doc_survey_approval'
      );
    BEGIN
      IF btrim(COALESCE(p_card.approved_parts, '')) <> '' THEN
        v_parts_finalized := btrim(COALESCE((p_card.approved_parts::jsonb)->>'finalized_at', '')) <> '';
      END IF;
    EXCEPTION WHEN others THEN
      v_parts_finalized := false;
    END;
    RETURN v_survey_approved AND v_survey_evidence AND v_parts_finalized;
  ELSIF p_stage = 11 THEN
    SELECT * INTO v_aa_state FROM public.bodyshop_v2_aa_state(p_card);
    v_aa_requested := (v_aa_state).requested;
    v_aa_done := (v_aa_state).done;
    RETURN COALESCE(p_floor_completed, false) AND (NOT v_aa_requested OR v_aa_done);
  ELSIF p_stage = 12 THEN
    SELECT * INTO v_aa_state FROM public.bodyshop_v2_aa_state(p_card);
  IF NOT (v_aa_state).requested THEN RETURN true; END IF;
    RETURN (v_aa_state).done;
  ELSIF p_stage = 13 THEN
    v_qc := lower(btrim(COALESCE(p_card.qc_status, '')));
    RETURN v_qc = 'pass';
  ELSIF p_stage = 14 THEN
    v_ri := lower(btrim(COALESCE(p_card.reinspection_status, '')));
    RETURN v_ri = 'completed';
  ELSIF p_stage = 15 THEN
    RETURN public.bodyshop_billing_recorded_for_waiver(p_card.billed_amount, p_card.parts_entry_status);
  ELSIF p_stage = 16 THEN
    RETURN lower(btrim(COALESCE(p_card.do_status, ''))) = 'received' AND p_card.do_amount IS NOT NULL;
  ELSIF p_stage = 17 THEN
    RETURN lower(btrim(COALESCE(p_card.delivery_status, ''))) = 'done'
      OR (
        lower(btrim(COALESCE(p_card.do_payment_status, ''))) = 'received'
        AND lower(btrim(COALESCE(p_card.customer_payment_status, ''))) = 'received'
      );
  ELSIF p_stage = 18 THEN
    RETURN lower(btrim(COALESCE(p_card.do_payment_status, ''))) = 'received'
      AND lower(btrim(COALESCE(p_card.customer_payment_status, ''))) = 'received';
  END IF;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_v2_stage_applicable(
  p_stage integer,
  p_card public.bodyshop_repair_cards
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_ct text;
  v_aa_state record;
BEGIN
  IF p_stage < 1 OR p_stage > 18 THEN RETURN false; END IF;
  v_ct := lower(btrim(COALESCE(p_card.customer_type, '')));
  IF p_stage = 8 AND v_ct IN ('cash', 'foc') THEN RETURN false; END IF;
  IF p_stage = 12 THEN
    SELECT * INTO v_aa_state FROM public.bodyshop_v2_aa_state(p_card);
    IF NOT (v_aa_state).requested OR (v_aa_state).done THEN RETURN false; END IF;
    RETURN true;
  END IF;
  RETURN true;
END;
$$;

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
    SELECT
      COALESCE(s.km_reading, 0) > 0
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

-- ── 3) Apply RPC uses resolver (web may omit stage arg) ────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_apply_operational_stage(
  p_repair_card_id integer,
  p_operational_stage integer DEFAULT NULL,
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

  v_stage := COALESCE(
    NULLIF(GREATEST(1, LEAST(18, COALESCE(p_operational_stage, 0))), 0),
    public.bodyshop_resolve_operational_stage(v_card)
  );
  v_prev := COALESCE(v_card.current_stage, 1);

  PERFORM set_config('bodyshop.operational_sync_active', '1', true);

  UPDATE public.bodyshop_repair_cards
  SET
    operational_stage = v_stage,
    current_stage = v_stage,
    current_stage_name = public.customer_bodyshop_stage_label(v_stage),
    updated_at = now()
  WHERE id = p_repair_card_id;

  PERFORM set_config('bodyshop.operational_sync_active', '0', true);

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

-- ── 4) Reconcile → operational authority when v2 active ────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_reconcile_repair_card_current_stage(p_repair_card_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, extensions
SET row_security TO off
AS $$
DECLARE
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_prev integer;
  v_new integer;
  v_v2 boolean := false;
BEGIN
  SELECT * INTO v_card FROM public.bodyshop_repair_cards WHERE id = p_repair_card_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'repair_card_not_found');
  END IF;

  IF lower(btrim(COALESCE(v_card.overall_status, 'active'))) <> 'active' THEN
    RETURN jsonb_build_object('ok', true, 'advanced', false, 'current_stage', v_card.current_stage);
  END IF;

  SELECT COALESCE(
    (SELECT is_active FROM public.bodyshop_stage_rule_versions WHERE rule_version = 'BODYSHOP-QUEUE-RULES-v2' LIMIT 1),
    false
  ) INTO v_v2;

  IF v_v2 THEN
    v_prev := GREATEST(1, LEAST(18, COALESCE(v_card.current_stage, 1)));
    v_new := public.bodyshop_resolve_operational_stage(v_card);

    IF v_new IS NOT DISTINCT FROM v_prev
       AND v_new IS NOT DISTINCT FROM v_card.operational_stage THEN
      RETURN jsonb_build_object(
        'ok', true,
        'advanced', false,
        'previous_stage', v_prev,
        'current_stage', v_prev,
        'operational_stage', v_new
      );
    END IF;

    PERFORM set_config('bodyshop.stage_reconcile_active', '1', true);
    PERFORM set_config('bodyshop.operational_sync_active', '1', true);

    UPDATE public.bodyshop_repair_cards
    SET
      operational_stage = v_new,
      current_stage = v_new,
      current_stage_name = public.customer_bodyshop_stage_label(v_new),
      updated_at = now()
    WHERE id = v_card.id;

    PERFORM set_config('bodyshop.operational_sync_active', '0', true);
    PERFORM set_config('bodyshop.stage_reconcile_active', '0', true);

    IF v_prev IS DISTINCT FROM v_new THEN
      INSERT INTO public.bodyshop_repair_card_stage_history (
        repair_card_id, from_stage, to_stage, source, reason, actor
      ) VALUES (
        p_repair_card_id,
        v_prev,
        v_new,
        'reconcile',
        'operational_stage_v2',
        auth.uid()
      );
    END IF;

    PERFORM public.recompute_bodyshop_stage_worklist_projection_for_card(v_card.id, 1, 18, 'stage_pointer_reconcile');

    RETURN jsonb_build_object(
      'ok', true,
      'advanced', v_new > v_prev,
      'regressed', v_new < v_prev,
      'previous_stage', v_prev,
      'current_stage', v_new,
      'operational_stage', v_new
    );
  END IF;

  RETURN public.bodyshop_reconcile_repair_card_current_stage_v1_legacy(p_repair_card_id);
END;
$$;

-- Preserve v1 reconcile under renamed function (body of 20261123120000 reconcile).
CREATE OR REPLACE FUNCTION public.bodyshop_reconcile_repair_card_current_stage_v1_legacy(p_repair_card_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, extensions
SET row_security TO off
AS $$
DECLARE
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_prev integer;
  v_min integer;
  v_new integer;
  v_survey_status text;
  v_survey_hold_reason text;
  v_floor_assigned boolean;
  v_manager_ok boolean;
  v_survey_approved boolean;
  v_survey_evidence boolean;
  v_approved_parts_finalized boolean := false;
  v_stage9_done boolean;
  v_stage10_done boolean;
  v_floor_completed boolean := false;
  v_has_open_assignment boolean := false;
  v_has_any_assignment boolean := false;
  v_additional_status text := 'none';
  v_additional_part_count integer := 0;
  v_additional_pending integer := 0;
  v_additional_requested boolean := false;
  v_stage12_done boolean := false;
  v_qc text;
  v_ri text;
  v_jc text;
  v_billed boolean := false;
  v_do_received boolean := false;
  v_any_payment boolean := false;
BEGIN
  SELECT * INTO v_card FROM public.bodyshop_repair_cards WHERE id = p_repair_card_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'repair_card_not_found');
  END IF;

  IF lower(btrim(COALESCE(v_card.overall_status, 'active'))) <> 'active' THEN
    RETURN jsonb_build_object('ok', true, 'advanced', false, 'current_stage', v_card.current_stage);
  END IF;

  v_prev := GREATEST(1, LEAST(18, COALESCE(v_card.current_stage, 1)));
  v_min := v_prev;

  IF COALESCE(v_card.estimated_amount, 0) > 0 THEN v_min := GREATEST(v_min, 6); END IF;
  IF btrim(COALESCE(v_card.estimation_approved_by, '')) <> '' THEN v_min := GREATEST(v_min, 7); END IF;
  IF btrim(COALESCE(v_card.claim_intimation_no, '')) <> '' THEN v_min := GREATEST(v_min, 8); END IF;

  v_survey_status := lower(btrim(COALESCE(v_card.survey_status, '')));
  v_survey_hold_reason := btrim(COALESCE(v_card.survey_hold_reason, ''));
  v_floor_assigned := lower(btrim(COALESCE(v_card.bodyshop_floor, ''))) IN ('floor 2', 'floor 3');
  v_manager_ok :=
    lower(btrim(COALESCE(v_card.bodyshop_survey_manager_verify_status, ''))) = 'verified'
    OR v_floor_assigned;
  v_survey_approved := (v_survey_status = 'approved');
  v_survey_evidence :=
    COALESCE(v_card.doc_survey_approval, false)
    OR lower(btrim(COALESCE(v_card.customer_survey_approval_status, ''))) = 'approved'
    OR EXISTS (
      SELECT 1 FROM public.bodyshop_repair_card_documents d
      WHERE d.repair_card_id = v_card.id AND d.doc_key = 'doc_survey_approval'
    )
    OR v_prev >= 10;

  BEGIN
    IF btrim(COALESCE(v_card.approved_parts, '')) <> '' THEN
      v_approved_parts_finalized := (btrim(COALESCE((v_card.approved_parts::jsonb)->>'finalized_at', '')) <> '');
    END IF;
  EXCEPTION WHEN others THEN
    v_approved_parts_finalized := false;
  END;

  v_stage9_done :=
    v_card.survey_date IS NOT NULL
    AND v_survey_status IN ('hold', 'approved')
    AND (v_survey_status <> 'hold' OR v_survey_hold_reason <> '')
    AND v_manager_ok
    AND v_floor_assigned;

  v_stage10_done := v_survey_approved AND v_survey_evidence AND v_approved_parts_finalized;
  IF v_stage9_done THEN v_min := GREATEST(v_min, 10); END IF;

  v_jc := upper(btrim(COALESCE(v_card.job_card_no, '')));

  SELECT
    EXISTS (
      SELECT 1 FROM public.bodyshop_assignments ba
      WHERE ba.is_active = true AND ba.bs_floor_completed_at IS NULL
        AND (ba.repair_card_id = v_card.id OR (ba.repair_card_id IS NULL AND v_jc <> '' AND upper(btrim(ba.job_card_number)) = v_jc))
    ),
    EXISTS (
      SELECT 1 FROM public.bodyshop_assignments ba
      WHERE ba.is_active = true
        AND (ba.repair_card_id = v_card.id OR (ba.repair_card_id IS NULL AND v_jc <> '' AND upper(btrim(ba.job_card_number)) = v_jc))
    )
  INTO v_has_open_assignment, v_has_any_assignment;

  IF v_stage10_done AND (v_floor_assigned OR v_has_open_assignment OR v_has_any_assignment) THEN
    v_min := GREATEST(v_min, 11);
  END IF;

  v_floor_completed :=
    lower(btrim(COALESCE(v_card.floor_status, ''))) = 'completed'
    OR EXISTS (
      SELECT 1 FROM public.bodyshop_assignments ba
      WHERE ba.is_active = true AND ba.bs_floor_completed_at IS NOT NULL
        AND (ba.repair_card_id = v_card.id OR (ba.repair_card_id IS NULL AND v_jc <> '' AND upper(btrim(ba.job_card_number)) = v_jc))
    );

  IF btrim(COALESCE(v_card.additional_approval, '')) <> '' THEN
    BEGIN
      v_additional_status := lower(btrim(COALESCE((v_card.additional_approval::jsonb) #>> '{decision,status}', 'pending')));
      IF jsonb_typeof((v_card.additional_approval::jsonb) #> '{request,parts}') = 'array' THEN
        v_additional_part_count := jsonb_array_length((v_card.additional_approval::jsonb) #> '{request,parts}');
      ELSIF jsonb_typeof((v_card.additional_approval::jsonb) #> '{decision,parts}') = 'array' THEN
        v_additional_part_count := jsonb_array_length((v_card.additional_approval::jsonb) #> '{decision,parts}');
      END IF;
      IF v_additional_part_count = 0 AND (
        btrim(COALESCE((v_card.additional_approval::jsonb) #>> '{request,part_no}', '')) <> ''
        OR btrim(COALESCE((v_card.additional_approval::jsonb) #>> '{request,part_description}', '')) <> ''
      ) THEN
        v_additional_part_count := 1;
      END IF;
      IF v_additional_part_count > 0 AND jsonb_typeof((v_card.additional_approval::jsonb) #> '{decision,parts}') = 'array' THEN
        SELECT count(*)::int INTO v_additional_pending
        FROM jsonb_array_elements((v_card.additional_approval::jsonb) #> '{decision,parts}') elem
        WHERE lower(btrim(COALESCE(elem->>'status', v_additional_status))) = 'pending';
      ELSIF v_additional_part_count > 0 AND v_additional_status = 'pending' THEN
        v_additional_pending := v_additional_part_count;
      END IF;
      IF v_additional_status NOT IN ('none', '') OR v_additional_part_count > 0 THEN
        v_additional_requested := true;
      END IF;
      v_stage12_done :=
        (v_additional_part_count > 0 AND v_additional_pending = 0)
        OR (v_additional_part_count = 0 AND v_additional_status IN ('approved', 'rejected'))
        OR v_prev > 12;
    EXCEPTION WHEN others THEN
      v_additional_requested := true;
      v_additional_status := 'pending';
      v_additional_part_count := 1;
      v_additional_pending := 1;
    END;
  END IF;

  IF v_floor_completed THEN
    IF v_additional_requested AND NOT v_stage12_done THEN
      v_min := GREATEST(v_min, 12);
    ELSE
      v_min := GREATEST(v_min, 13);
    END IF;
  END IF;

  v_qc := lower(btrim(COALESCE(v_card.qc_status, '')));
  v_ri := lower(btrim(COALESCE(v_card.reinspection_status, '')));
  IF v_floor_completed AND v_qc = 'pass' THEN
    IF v_ri = 'completed' THEN v_min := GREATEST(v_min, 15);
    ELSE v_min := GREATEST(v_min, 14);
    END IF;
  END IF;

  IF v_card.pre_billing_stages_waived_at IS NOT NULL
     AND public.bodyshop_billing_recorded_for_waiver(v_card.billed_amount, v_card.parts_entry_status) THEN
    v_min := GREATEST(v_min, 15);
  END IF;

  IF v_min >= 15 AND v_min <> 17 THEN
    v_billed := public.bodyshop_billing_recorded_for_waiver(v_card.billed_amount, v_card.parts_entry_status);
    v_do_received := lower(btrim(COALESCE(v_card.do_status, ''))) = 'received' AND v_card.do_amount IS NOT NULL;
    v_any_payment :=
      lower(btrim(COALESCE(v_card.do_payment_status, ''))) IN ('partial', 'received')
      OR lower(btrim(COALESCE(v_card.customer_payment_status, ''))) IN ('partial', 'received');
    IF v_do_received OR v_any_payment THEN v_min := GREATEST(v_min, 18);
    ELSIF v_billed THEN v_min := GREATEST(v_min, 16);
    END IF;
  END IF;

  v_new := GREATEST(v_prev, LEAST(18, v_min));

  IF v_new = v_prev THEN
    RETURN jsonb_build_object('ok', true, 'advanced', false, 'previous_stage', v_prev, 'current_stage', v_prev);
  END IF;

  PERFORM set_config('bodyshop.stage_reconcile_active', '1', true);

  UPDATE public.bodyshop_repair_cards
  SET current_stage = v_new,
      current_stage_name = public.customer_bodyshop_stage_label(v_new),
      updated_at = now()
  WHERE id = v_card.id;

  PERFORM set_config('bodyshop.stage_reconcile_active', '0', true);
  PERFORM public.recompute_bodyshop_stage_worklist_projection_for_card(v_card.id, 1, 18, 'stage_pointer_reconcile');

  RETURN jsonb_build_object('ok', true, 'advanced', true, 'previous_stage', v_prev, 'current_stage', v_new);
END;
$$;

REVOKE ALL ON FUNCTION public.bodyshop_reconcile_repair_card_current_stage_v1_legacy(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bodyshop_reconcile_repair_card_current_stage_v1_legacy(integer) TO service_role;
-- ── 5) Patched recompute (exclusive v2 projection) ─────────────────────────────
CREATE OR REPLACE FUNCTION public.recompute_bodyshop_stage_worklist_projection_for_card(p_repair_card_id integer, p_stage_from integer DEFAULT 1, p_stage_to integer DEFAULT 18, p_reason text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
	v_card public.bodyshop_repair_cards%ROWTYPE;
	v_stage integer;
	v_rule_version text;
	v_is_active boolean;
	v_effective_current_stage integer;
	v_customer_type text;
	v_no_docs_required boolean;
	v_stage1_done boolean;
	v_stage2_done boolean;
	v_stage3_done boolean;
	v_stage4_done boolean;
	v_stage5_done boolean;
	v_stage6_done boolean;
	v_stage7_done boolean;
	v_stage8_done boolean;
	v_survey_status text;
	v_survey_hold_reason text;
	v_survey_approved boolean;
	v_survey_approval_evidence boolean;
	v_floor_assigned boolean;
	v_floor_completed boolean;
	v_stage9_done boolean;
	v_stage10_done boolean;
	v_stage11_done boolean;
	v_stage12_done boolean;
	v_stage10_ready boolean;
	v_stage11_ready boolean;
	v_approved_parts_finalized boolean := false;
	v_approved_parts_payload jsonb;
	v_additional_approval_text text;
	v_additional_approval_payload jsonb;
	v_additional_parse_ok boolean := false;
	v_additional_status text := 'none';
	v_additional_requested boolean := false;
	v_additional_part_states_count integer := 0;
	v_additional_pending_count integer := 0;
	v_additional_approved_count integer := 0;
	v_additional_rejected_count integer := 0;
	v_decision_parts jsonb := '[]'::jsonb;
	v_legacy_decision_status text := 'pending';
	v_request_parts_count integer := 0;
	v_request_fallback_present boolean := false;
	v_idx integer;
	v_part_status text;
	v_done boolean;
	v_pending boolean;
	v_ready boolean;
	v_reason_codes text[];
	v_pre_billing_waived boolean;
	v_operational integer;
	v_has_km boolean := false;
	v_intake_photo_count integer := 0;
	v_floor_completed_v2 boolean := false;
	v_is_v2 boolean := false;
BEGIN
	SELECT * INTO v_card
	FROM public.bodyshop_repair_cards
	WHERE id = p_repair_card_id;

	IF NOT FOUND THEN
		DELETE FROM public.bodyshop_stage_worklist_projection
		WHERE repair_card_id = p_repair_card_id;
		RETURN;
	END IF;

	SELECT rule_version INTO v_rule_version
	FROM public.bodyshop_stage_rule_versions
	WHERE is_active = true
	ORDER BY created_at DESC
	LIMIT 1;

	IF v_rule_version IS NULL THEN
		v_rule_version := 'BODYSHOP-QUEUE-RULES-v1';
	END IF;

	v_is_active := (COALESCE(v_card.overall_status, 'active') = 'active');
	v_pre_billing_waived := (
		v_card.pre_billing_stages_waived_at IS NOT NULL
		AND public.bodyshop_billing_recorded_for_waiver(v_card.billed_amount, v_card.parts_entry_status)
	);
	v_effective_current_stage := COALESCE(v_card.current_stage, 1);
	v_is_v2 := (v_rule_version = 'BODYSHOP-QUEUE-RULES-v2');

	IF v_card.reception_entry_id IS NOT NULL THEN
		SELECT COALESCE(s.km_reading, 0) > 0 INTO v_has_km
		FROM public.service_reception_entries s WHERE s.id = v_card.reception_entry_id;
		SELECT count(*)::int INTO v_intake_photo_count
		FROM public.bodyshop_intake_vehicle_photos ph WHERE ph.reception_entry_id = v_card.reception_entry_id;
	END IF;

	v_floor_completed_v2 :=
		lower(btrim(COALESCE(v_card.floor_status, ''))) = 'completed'
		OR EXISTS (
			SELECT 1 FROM public.bodyshop_assignments ba
			WHERE ba.is_active = true AND ba.bs_floor_completed_at IS NOT NULL
				AND (ba.repair_card_id = v_card.id OR (ba.repair_card_id IS NULL AND upper(btrim(COALESCE(ba.job_card_number,''))) = upper(btrim(COALESCE(v_card.job_card_no,'')))))
		);

	IF v_is_v2 AND v_is_active THEN
		v_operational := public.bodyshop_resolve_operational_stage(v_card);
		IF COALESCE(current_setting('bodyshop.operational_sync_active', true), '0') <> '1' THEN
			PERFORM set_config('bodyshop.operational_sync_active', '1', true);
			UPDATE public.bodyshop_repair_cards
			SET operational_stage = v_operational,
			    current_stage = v_operational,
			    current_stage_name = public.customer_bodyshop_stage_label(v_operational),
			    updated_at = now()
			WHERE id = v_card.id
			  AND (operational_stage IS DISTINCT FROM v_operational OR current_stage IS DISTINCT FROM v_operational);
			SELECT * INTO v_card FROM public.bodyshop_repair_cards WHERE id = p_repair_card_id;
			v_effective_current_stage := v_operational;
			PERFORM set_config('bodyshop.operational_sync_active', '0', true);
		END IF;
	ELSE
		v_operational := COALESCE(v_card.operational_stage, v_effective_current_stage);
	END IF;

	v_customer_type := lower(btrim(COALESCE(v_card.customer_type, '')));
	v_no_docs_required := v_customer_type IN ('cash', 'foc');

	v_stage1_done := (v_effective_current_stage > 1);
	v_stage2_done := (v_effective_current_stage > 2);
	v_stage3_done := (v_effective_current_stage > 3);
	v_stage4_done := (v_effective_current_stage > 4);

	v_stage5_done := (
		v_no_docs_required
		OR (
			v_customer_type = 'individual'
			AND COALESCE(v_card.doc_claim_form, false)
			AND COALESCE(v_card.doc_rc, false)
			AND COALESCE(v_card.doc_insurance, false)
			AND COALESCE(v_card.doc_dl, false)
			AND COALESCE(v_card.doc_aadhaar, false)
			AND COALESCE(v_card.doc_pan, false)
		)
		OR (
			v_customer_type = 'firm'
			AND COALESCE(v_card.doc_claim_form, false)
			AND COALESCE(v_card.doc_rc, false)
			AND COALESCE(v_card.doc_insurance, false)
			AND COALESCE(v_card.doc_dl, false)
			AND COALESCE(v_card.doc_aadhaar, false)
			AND COALESCE(v_card.doc_pan, false)
			AND COALESCE(v_card.doc_gst, false)
			AND COALESCE(v_card.doc_company_pan, false)
			AND COALESCE(v_card.doc_bank_detail, false)
		)
		OR v_effective_current_stage > 5
	);

	v_stage6_done := (COALESCE(v_card.estimated_amount, 0) > 0 OR v_effective_current_stage > 6);
	v_stage7_done := (btrim(COALESCE(v_card.estimation_approved_by, '')) <> '' OR v_effective_current_stage > 7);
	v_stage8_done := (btrim(COALESCE(v_card.claim_intimation_no, '')) <> '' OR v_effective_current_stage > 8);

	v_survey_status := lower(btrim(COALESCE(v_card.survey_status, '')));
	v_survey_hold_reason := btrim(COALESCE(v_card.survey_hold_reason, ''));
	v_survey_approved := (v_survey_status = 'approved');
	v_floor_assigned := lower(btrim(COALESCE(v_card.bodyshop_floor, ''))) IN ('floor 2', 'floor 3');
	v_floor_completed := (lower(btrim(COALESCE(v_card.floor_status, ''))) = 'completed' OR EXISTS (SELECT 1 FROM public.bodyshop_assignments ba WHERE ba.is_active = true AND ba.bs_floor_completed_at IS NOT NULL AND (ba.repair_card_id = v_card.id OR upper(trim(COALESCE(ba.job_card_number, ''))) = upper(trim(COALESCE(v_card.job_card_no, ''))))));

	SELECT EXISTS (
		SELECT 1
		FROM public.bodyshop_repair_card_documents d
		WHERE d.repair_card_id = v_card.id
			AND d.doc_key = 'doc_survey_approval'
	) INTO v_survey_approval_evidence;
	v_survey_approval_evidence := (v_survey_approval_evidence OR v_effective_current_stage >= 10);

	BEGIN
		IF btrim(COALESCE(v_card.approved_parts, '')) <> '' THEN
			v_approved_parts_payload := v_card.approved_parts::jsonb;
			v_approved_parts_finalized := (btrim(COALESCE(v_approved_parts_payload->>'finalized_at', '')) <> '');
		END IF;
	EXCEPTION WHEN others THEN
		v_approved_parts_finalized := false;
	END;

	v_additional_approval_text := btrim(COALESCE(v_card.additional_approval, ''));
	IF v_additional_approval_text <> '' THEN
		BEGIN
			v_additional_approval_payload := v_additional_approval_text::jsonb;
			v_additional_parse_ok := true;
		EXCEPTION WHEN others THEN
			v_additional_parse_ok := false;
		END;

		IF v_additional_parse_ok THEN
			v_legacy_decision_status := lower(btrim(COALESCE(v_additional_approval_payload #>> '{decision,status}', 'pending')));
			IF v_legacy_decision_status NOT IN ('pending', 'approved', 'rejected') THEN
				v_legacy_decision_status := 'pending';
			END IF;

			IF jsonb_typeof(v_additional_approval_payload #> '{request,parts}') = 'array' THEN
				v_request_parts_count := jsonb_array_length(v_additional_approval_payload #> '{request,parts}');
			END IF;

			v_request_fallback_present := (
				btrim(COALESCE(v_additional_approval_payload #>> '{request,part_no}', '')) <> ''
				OR btrim(COALESCE(v_additional_approval_payload #>> '{request,part_description}', '')) <> ''
				OR btrim(COALESCE(v_additional_approval_payload #>> '{request,reason}', '')) <> ''
				OR btrim(COALESCE(v_additional_approval_payload #>> '{request,part_image_path}', '')) <> ''
			);

			v_additional_part_states_count := CASE
				WHEN v_request_parts_count > 0 THEN v_request_parts_count
				WHEN v_request_fallback_present THEN 1
				ELSE 0
			END;

			IF jsonb_typeof(v_additional_approval_payload #> '{decision,parts}') = 'array' THEN
				v_decision_parts := (v_additional_approval_payload #> '{decision,parts}');
			ELSE
				v_decision_parts := '[]'::jsonb;
			END IF;

			IF v_additional_part_states_count > 0 THEN
				FOR v_idx IN 0..(v_additional_part_states_count - 1) LOOP
					v_part_status := lower(btrim(COALESCE(v_decision_parts -> v_idx ->> 'status', v_legacy_decision_status)));
					IF v_part_status NOT IN ('pending', 'approved', 'rejected') THEN
						v_part_status := 'pending';
					END IF;

					IF v_part_status = 'pending' THEN
						v_additional_pending_count := v_additional_pending_count + 1;
					ELSIF v_part_status = 'approved' THEN
						v_additional_approved_count := v_additional_approved_count + 1;
					ELSIF v_part_status = 'rejected' THEN
						v_additional_rejected_count := v_additional_rejected_count + 1;
					END IF;
				END LOOP;

				IF v_additional_pending_count > 0 THEN
					v_additional_status := 'pending';
				ELSIF v_additional_approved_count > 0 AND v_additional_rejected_count > 0 THEN
					v_additional_status := 'mixed';
				ELSIF v_additional_approved_count = v_additional_part_states_count THEN
					v_additional_status := 'approved';
				ELSIF v_additional_rejected_count = v_additional_part_states_count THEN
					v_additional_status := 'rejected';
				ELSE
					v_additional_status := 'pending';
				END IF;
			ELSE
				v_additional_status := v_legacy_decision_status;
				v_additional_pending_count := CASE WHEN v_additional_status = 'pending' THEN 1 ELSE 0 END;
			END IF;
		ELSE
			v_additional_status := 'pending';
			v_additional_part_states_count := 1;
			v_additional_pending_count := 1;
		END IF;
	END IF;

	v_additional_requested := (v_additional_status <> 'none');

	v_stage9_done := (
		(v_card.survey_date IS NOT NULL)
		AND (v_survey_status IN ('hold', 'approved'))
		AND (v_survey_status <> 'hold' OR v_survey_hold_reason <> '')
		AND v_floor_assigned
	);

	v_stage10_done := (v_survey_approved AND v_survey_approval_evidence AND v_approved_parts_finalized);
	v_stage10_ready := (
		v_stage1_done
		AND v_stage2_done
		AND v_stage3_done
		AND v_stage4_done
		AND v_stage5_done
		AND v_stage6_done
		AND v_stage7_done
		AND v_stage8_done
		AND v_survey_approved
		AND v_survey_approval_evidence
	);
	v_stage11_ready := (v_stage10_ready AND v_stage9_done);

	v_stage12_done := (
		(v_additional_part_states_count > 0 AND v_additional_pending_count = 0)
		OR (v_additional_part_states_count = 0 AND v_additional_status IN ('approved', 'rejected'))
		OR v_effective_current_stage > 12
	);

	v_stage11_done := (v_floor_completed AND (NOT v_additional_requested OR v_stage12_done));

	p_stage_from := GREATEST(1, COALESCE(p_stage_from, 1));
	p_stage_to := LEAST(18, COALESCE(p_stage_to, 18));

	IF p_stage_from > p_stage_to THEN
		p_stage_from := 1;
		p_stage_to := 18;
	END IF;

	FOR v_stage IN p_stage_from..p_stage_to LOOP
		v_ready := v_is_active;
		v_done := false;
		v_pending := false;
		v_reason_codes := ARRAY[]::text[];

		IF p_reason IS NOT NULL THEN
			v_reason_codes := array_append(v_reason_codes, p_reason);
		END IF;

		IF NOT v_is_active THEN
			v_done := false;
			v_pending := false;
		ELSE
			IF v_is_v2 THEN
				v_done := public.bodyshop_v2_stage_done(v_stage, v_card, v_has_km, v_intake_photo_count, v_floor_completed_v2);
				v_pending := v_is_active AND (v_stage = v_operational) AND NOT v_done;
				IF p_reason IS NOT NULL AND NOT (p_reason = ANY(v_reason_codes)) THEN
					v_reason_codes := array_append(v_reason_codes, p_reason);
				END IF;
				IF v_pending AND v_stage = v_operational THEN
					v_reason_codes := array_append(v_reason_codes, 'operational_stage_v2');
				END IF;
			ELSE
				IF v_stage = 1 THEN
				v_done := v_stage1_done;
				v_pending := NOT v_stage1_done;
			ELSIF v_stage = 2 THEN
				v_done := v_stage2_done;
				v_pending := NOT v_stage2_done;
			ELSIF v_stage = 3 THEN
				v_done := v_stage3_done;
				v_pending := NOT v_stage3_done;
			ELSIF v_stage = 4 THEN
				v_done := v_stage4_done;
				v_pending := NOT v_stage4_done;
			ELSIF v_stage = 5 THEN
				v_done := v_stage5_done;
				v_pending := v_stage1_done AND v_stage2_done AND v_stage3_done AND v_stage4_done AND NOT v_stage5_done;
			ELSIF v_stage = 6 THEN
				v_done := v_stage6_done;
				v_pending := v_stage1_done AND v_stage2_done AND v_stage3_done AND v_stage4_done AND v_stage5_done AND NOT v_stage6_done;
			ELSIF v_stage = 7 THEN
				v_done := v_stage7_done;
				v_pending := v_stage1_done AND v_stage2_done AND v_stage3_done AND v_stage4_done AND v_stage5_done AND v_stage6_done AND NOT v_stage7_done;
			ELSIF v_stage = 8 THEN
				v_done := v_stage8_done;
				v_pending := v_stage1_done AND v_stage2_done AND v_stage3_done AND v_stage4_done AND v_stage5_done AND v_stage6_done AND v_stage7_done AND NOT v_stage8_done;
			ELSIF v_stage = 9 THEN
				v_done := v_stage9_done;
				v_pending := v_stage1_done AND v_stage2_done AND v_stage3_done AND v_stage4_done AND v_stage5_done AND v_stage6_done AND v_stage7_done AND v_stage8_done AND NOT v_stage9_done;

				IF v_pending AND v_card.survey_date IS NULL THEN
					v_reason_codes := array_append(v_reason_codes, 'survey_date_missing');
				END IF;
				IF v_pending AND v_survey_status NOT IN ('hold', 'approved') THEN
					v_reason_codes := array_append(v_reason_codes, 'survey_status_invalid');
				END IF;
				IF v_pending AND v_survey_status = 'hold' AND v_survey_hold_reason = '' THEN
					v_reason_codes := array_append(v_reason_codes, 'survey_hold_reason_missing');
				END IF;
				IF v_pending AND NOT v_floor_assigned THEN
					v_reason_codes := array_append(v_reason_codes, 'survey_floor_not_assigned');
				END IF;
			ELSIF v_stage = 10 THEN
				v_done := v_stage10_done;
				v_pending := v_stage10_ready AND NOT v_stage10_done;

				IF v_pending AND NOT v_survey_approved THEN
					v_reason_codes := array_append(v_reason_codes, 'survey_not_approved');
				END IF;
				IF v_pending AND NOT v_survey_approval_evidence THEN
					v_reason_codes := array_append(v_reason_codes, 'survey_approval_evidence_missing');
				END IF;
				IF v_pending AND NOT v_approved_parts_finalized THEN
					v_reason_codes := array_append(v_reason_codes, 'approved_parts_not_finalized');
				END IF;
			ELSIF v_stage = 11 THEN
				v_done := v_stage11_done;
				v_pending := NOT v_stage11_done;

				IF v_pending AND NOT v_stage10_done THEN
					v_reason_codes := array_append(v_reason_codes, 'stage10_not_done');
				END IF;
				IF v_pending AND NOT v_floor_completed THEN
					v_reason_codes := array_append(v_reason_codes, 'floor_not_completed');
				END IF;
				IF v_pending AND v_additional_requested AND NOT v_stage12_done THEN
					v_reason_codes := array_append(v_reason_codes, 'additional_approval_pending');
				END IF;
			ELSIF v_stage = 12 THEN
				v_done := v_stage12_done;
				v_pending := v_stage11_ready AND v_additional_requested AND NOT v_stage12_done;

				IF v_pending AND v_additional_part_states_count > 0 AND v_additional_pending_count > 0 THEN
					v_reason_codes := array_append(v_reason_codes, 'additional_approval_part_pending');
				END IF;
				IF v_pending AND v_additional_part_states_count = 0 AND v_additional_status NOT IN ('approved', 'rejected') THEN
					v_reason_codes := array_append(v_reason_codes, 'additional_approval_decision_missing');
				END IF;
			ELSIF v_stage BETWEEN 13 AND 18 THEN
				IF v_pre_billing_waived AND v_stage >= 15 THEN
					IF v_stage = 15 THEN
						v_done := public.bodyshop_billing_recorded_for_waiver(v_card.billed_amount, v_card.parts_entry_status);
						v_pending := NOT v_done;
					ELSIF v_stage = 16 THEN
						v_done := lower(btrim(COALESCE(v_card.do_status, ''))) = 'received'
							AND v_card.do_amount IS NOT NULL;
						v_pending := public.bodyshop_billing_recorded_for_waiver(v_card.billed_amount, v_card.parts_entry_status) AND NOT v_done;
					ELSIF v_stage = 17 THEN
						v_done := lower(btrim(COALESCE(v_card.delivery_status, ''))) = 'done';
						v_pending := lower(btrim(COALESCE(v_card.do_payment_status, ''))) = 'received'
							AND lower(btrim(COALESCE(v_card.customer_payment_status, ''))) = 'received'
							AND NOT v_done;
					ELSIF v_stage = 18 THEN
						v_done := lower(btrim(COALESCE(v_card.do_payment_status, ''))) = 'received'
							AND lower(btrim(COALESCE(v_card.customer_payment_status, ''))) = 'received';
						v_pending := NOT v_done
							AND (
								lower(btrim(COALESCE(v_card.do_status, ''))) = 'received'
								OR lower(btrim(COALESCE(v_card.do_payment_status, ''))) IN ('partial', 'received')
								OR lower(btrim(COALESCE(v_card.customer_payment_status, ''))) IN ('partial', 'received')
							);
					ELSE
						v_done := true;
						v_pending := false;
					END IF;
				ELSE
					v_done := (v_effective_current_stage > v_stage);
					v_pending := (v_effective_current_stage = v_stage);
				END IF;
			ELSE
				v_done := (v_stage < v_effective_current_stage);
				v_pending := (v_stage = v_effective_current_stage);
			END IF;
			END IF;

			IF v_pre_billing_waived AND v_stage BETWEEN 1 AND 14 THEN
				v_done := true;
				v_pending := false;
				IF NOT ('admin_waived_pre_billing' = ANY(v_reason_codes)) THEN
					v_reason_codes := array_append(v_reason_codes, 'admin_waived_pre_billing');
				END IF;
			END IF;
		END IF;

		INSERT INTO public.bodyshop_stage_worklist_projection (
			repair_card_id,
			stage_no,
			is_ready,
			is_done,
			is_pending,
			reason_codes,
			rule_version,
			computed_at,
			source_hash,
			dealer_code,
			branch,
			advisor_key,
			updated_at
		) VALUES (
			v_card.id,
			v_stage,
			v_ready,
			v_done,
			v_pending,
			to_jsonb(v_reason_codes),
			v_rule_version,
			now(),
			md5(
				COALESCE(v_card.id::text, '') || ':' ||
				COALESCE(v_card.current_stage::text, '') || ':' ||
				COALESCE(v_card.survey_date::text, '') || ':' ||
				COALESCE(v_card.survey_status, '') || ':' ||
				COALESCE(v_card.bodyshop_floor, '') || ':' ||
				COALESCE(v_card.floor_status, '') || ':' ||
				COALESCE(v_card.approved_parts, '') || ':' ||
				COALESCE(v_card.additional_approval, '') || ':' ||
				COALESCE(v_card.overall_status, '') || ':' ||
				COALESCE(array_to_string(v_reason_codes, ','), '') || ':' ||
				COALESCE(v_rule_version, '')
			),
			split_part(COALESCE(v_card.sa_employee_code, ''), '_', 1),
			v_card.branch,
			COALESCE(v_card.sa_employee_code, ''),
			now()
		)
		ON CONFLICT (repair_card_id, stage_no)
		DO UPDATE SET
			is_ready = EXCLUDED.is_ready,
			is_done = EXCLUDED.is_done,
			is_pending = EXCLUDED.is_pending,
			reason_codes = EXCLUDED.reason_codes,
			rule_version = EXCLUDED.rule_version,
			computed_at = EXCLUDED.computed_at,
			source_hash = EXCLUDED.source_hash,
			dealer_code = EXCLUDED.dealer_code,
			branch = EXCLUDED.branch,
			advisor_key = EXCLUDED.advisor_key,
			updated_at = now();
	END LOOP;
END;
$$;

-- ── 6) Card-change trigger: skip reconcile during operational sync ─────────────
CREATE OR REPLACE FUNCTION public.trg_bodyshop_stage_worklist_projection_card_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
DECLARE
	v_from integer := 1;
	v_to integer := 18;
	v_reason text := 'fallback_full_recompute';
	v_v2 boolean := false;
BEGIN
	SELECT COALESCE(
		(SELECT is_active FROM public.bodyshop_stage_rule_versions WHERE rule_version = 'BODYSHOP-QUEUE-RULES-v2' LIMIT 1),
		false
	) INTO v_v2;

	IF TG_OP = 'INSERT' THEN
		v_from := 1; v_to := 18; v_reason := 'card_insert';
	ELSIF v_v2 THEN
		v_from := 1; v_to := 18; v_reason := 'card_change_v2';
	ELSE
		IF NEW.overall_status IS DISTINCT FROM OLD.overall_status
			OR NEW.current_stage IS DISTINCT FROM OLD.current_stage
			OR NEW.current_stage_name IS DISTINCT FROM OLD.current_stage_name THEN
			v_from := 1; v_to := 18; v_reason := 'card_status_or_pointer_change';
		ELSIF NEW.customer_type IS DISTINCT FROM OLD.customer_type
			OR NEW.doc_claim_form IS DISTINCT FROM OLD.doc_claim_form
			OR NEW.doc_rc IS DISTINCT FROM OLD.doc_rc
			OR NEW.doc_insurance IS DISTINCT FROM OLD.doc_insurance
			OR NEW.doc_dl IS DISTINCT FROM OLD.doc_dl
			OR NEW.doc_aadhaar IS DISTINCT FROM OLD.doc_aadhaar
			OR NEW.doc_pan IS DISTINCT FROM OLD.doc_pan
			OR NEW.doc_kyc IS DISTINCT FROM OLD.doc_kyc
			OR NEW.doc_gst IS DISTINCT FROM OLD.doc_gst
			OR NEW.doc_company_pan IS DISTINCT FROM OLD.doc_company_pan
			OR NEW.doc_bank_detail IS DISTINCT FROM OLD.doc_bank_detail THEN
			v_from := 5; v_to := 12; v_reason := 'customer_type_or_docs_change';
		ELSIF NEW.estimated_amount IS DISTINCT FROM OLD.estimated_amount THEN
			v_from := 6; v_to := 12; v_reason := 'estimated_amount_change';
		ELSIF NEW.estimation_approved_by IS DISTINCT FROM OLD.estimation_approved_by THEN
			v_from := 7; v_to := 12; v_reason := 'estimation_approved_by_change';
		ELSIF NEW.claim_intimation_no IS DISTINCT FROM OLD.claim_intimation_no THEN
			v_from := 8; v_to := 12; v_reason := 'claim_intimation_change';
		ELSIF NEW.survey_date IS DISTINCT FROM OLD.survey_date
			OR NEW.survey_status IS DISTINCT FROM OLD.survey_status
			OR NEW.survey_hold_reason IS DISTINCT FROM OLD.survey_hold_reason THEN
			v_from := 9; v_to := 12; v_reason := 'survey_fields_change';
		ELSIF NEW.customer_survey_approval_status IS DISTINCT FROM OLD.customer_survey_approval_status
			OR NEW.customer_survey_rejection_reason IS DISTINCT FROM OLD.customer_survey_rejection_reason
			OR NEW.doc_survey_approval IS DISTINCT FROM OLD.doc_survey_approval
			OR NEW.bodyshop_survey_manager_verify_status IS DISTINCT FROM OLD.bodyshop_survey_manager_verify_status THEN
			v_from := 9; v_to := 14; v_reason := 'survey_approval_or_manager_verify_change';
		ELSIF NEW.approved_parts IS DISTINCT FROM OLD.approved_parts THEN
			v_from := 10; v_to := 14; v_reason := 'approved_parts_change';
		ELSIF NEW.additional_approval IS DISTINCT FROM OLD.additional_approval THEN
			v_from := 11; v_to := 14; v_reason := 'additional_approval_change';
		ELSIF NEW.bodyshop_floor IS DISTINCT FROM OLD.bodyshop_floor
			OR NEW.floor_status IS DISTINCT FROM OLD.floor_status
			OR NEW.floor_hold_reason IS DISTINCT FROM OLD.floor_hold_reason
			OR NEW.qc_status IS DISTINCT FROM OLD.qc_status
			OR NEW.reinspection_status IS DISTINCT FROM OLD.reinspection_status THEN
			v_from := 9; v_to := 18; v_reason := 'floor_or_qc_change';
		END IF;
	END IF;

	PERFORM public.recompute_bodyshop_stage_worklist_projection_for_card(NEW.id, v_from, v_to, v_reason);

	IF coalesce(current_setting('bodyshop.stage_reconcile_active', true), '0') <> '1'
	   AND coalesce(current_setting('bodyshop.operational_sync_active', true), '0') <> '1' THEN
		PERFORM public.bodyshop_reconcile_repair_card_current_stage(NEW.id);
	END IF;
	RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bodyshop_stage_worklist_projection_card_change ON public.bodyshop_repair_cards;
CREATE TRIGGER trg_bodyshop_stage_worklist_projection_card_change
  AFTER INSERT OR UPDATE OF
    overall_status,
    operational_stage,
    current_stage,
    current_stage_name,
    customer_type,
    customer_group_wa_sent_at,
    pre_billing_stages_waived_at,
    doc_claim_form,
    doc_rc,
    doc_insurance,
    doc_dl,
    doc_aadhaar,
    doc_pan,
    doc_kyc,
    doc_gst,
    doc_company_pan,
    doc_bank_detail,
    estimated_amount,
    estimation_approved_by,
    claim_intimation_no,
    survey_date,
    survey_status,
    survey_hold_reason,
    customer_survey_approval_status,
    customer_survey_rejection_reason,
    doc_survey_approval,
    bodyshop_survey_manager_verify_status,
    approved_parts,
    additional_approval,
    bodyshop_floor,
    floor_status,
    floor_hold_reason,
    qc_status,
    reinspection_status,
    parts_entry_status,
    billed_amount,
    do_status,
    do_amount,
    do_payment_status,
    customer_payment_status,
    delivery_status
  ON public.bodyshop_repair_cards
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_bodyshop_stage_worklist_projection_card_change();

-- Write guard: staff cannot set pointer ahead of DB resolver under v2
CREATE OR REPLACE FUNCTION public.enforce_bodyshop_operational_stage_v2_write()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_v2 boolean := false;
  v_resolved integer;
BEGIN
  SELECT COALESCE(
    (SELECT is_active FROM public.bodyshop_stage_rule_versions WHERE rule_version = 'BODYSHOP-QUEUE-RULES-v2' LIMIT 1),
    false
  ) INTO v_v2;
  IF NOT v_v2 THEN RETURN NEW; END IF;
  IF coalesce(current_setting('bodyshop.stage_reconcile_active', true), '0') = '1' THEN RETURN NEW; END IF;
  IF coalesce(current_setting('bodyshop.operational_sync_active', true), '0') = '1' THEN RETURN NEW; END IF;
  IF NEW.current_stage IS NOT DISTINCT FROM OLD.current_stage
     AND NEW.operational_stage IS NOT DISTINCT FROM OLD.operational_stage THEN
    RETURN NEW;
  END IF;
  v_resolved := public.bodyshop_resolve_operational_stage(NEW);
  NEW.operational_stage := v_resolved;
  NEW.current_stage := v_resolved;
  NEW.current_stage_name := public.customer_bodyshop_stage_label(v_resolved);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bodyshop_operational_stage_v2_write ON public.bodyshop_repair_cards;
CREATE TRIGGER trg_bodyshop_operational_stage_v2_write
  BEFORE UPDATE OF operational_stage, current_stage, current_stage_name ON public.bodyshop_repair_cards
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_bodyshop_operational_stage_v2_write();

-- ── 7) Customer portal: expose operational stage ─────────────────────────────
CREATE OR REPLACE FUNCTION public.customer_get_repair_card(p_session_token text, p_reg_number text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO public, extensions
SET row_security TO off
AS $$
DECLARE
  v_sess record;
  v_reg text;
  v_regs text[];
  v_row jsonb;
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_effective integer;
  v_display integer;
  v_op integer;
BEGIN
  SELECT * INTO v_sess FROM public.customer_require_session(p_session_token);
  v_regs := public.customer_my_reg_keys(v_sess.phone);
  IF p_reg_number IS NOT NULL AND btrim(p_reg_number) <> '' THEN
    v_reg := public.customer_assert_reg(p_session_token, p_reg_number);
  END IF;

  SELECT b.* INTO v_card
  FROM public.bodyshop_repair_cards b
  WHERE public.customer_norm_reg(b.reg_number) = ANY(v_regs)
    AND (v_reg IS NULL OR public.customer_norm_reg(b.reg_number) = v_reg)
  ORDER BY b.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN RETURN NULL; END IF;

  v_effective := public.customer_bodyshop_effective_stage(v_card);
  v_op := COALESCE(NULLIF(v_card.operational_stage, 0), v_effective);

  SELECT COALESCE(max(p.stage_no) FILTER (WHERE p.is_pending), v_op)
  INTO v_display
  FROM public.bodyshop_stage_worklist_projection p
  WHERE p.repair_card_id = v_card.id;

  SELECT
    (to_jsonb(b) - 'sa_employee_code' - 'created_by')
    || jsonb_build_object(
      'operational_stage', v_op,
      'customer_effective_stage', v_effective,
      'customer_effective_stage_name', public.customer_bodyshop_stage_label(v_effective),
      'customer_display_stage', COALESCE(v_display, v_op),
      'customer_display_stage_name', public.customer_bodyshop_stage_label(COALESCE(v_display, v_op)),
      'pending_worklist_stages',
      COALESCE(
        (
          SELECT jsonb_agg(p.stage_no ORDER BY p.stage_no)
          FROM public.bodyshop_stage_worklist_projection p
          WHERE p.repair_card_id = b.id AND p.is_pending = true
        ),
        '[]'::jsonb
      ),
      'worklist_stages',
      COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'stage_no', p.stage_no,
              'is_done', p.is_done,
              'is_pending', p.is_pending,
              'is_ready', p.is_ready
            )
            ORDER BY p.stage_no
          )
          FROM public.bodyshop_stage_worklist_projection p
          WHERE p.repair_card_id = b.id
        ),
        '[]'::jsonb
      ),
      'estimate_document',
      (
        SELECT jsonb_build_object(
          'doc_key', d.doc_key,
          'file_name', d.file_name,
          'content_type', d.content_type,
          'drive_url', NULLIF(btrim(COALESCE(d.drive_url, '')), ''),
          'drive_file_id', NULLIF(btrim(COALESCE(d.drive_file_id, '')), ''),
          'storage_bucket', COALESCE(NULLIF(btrim(d.storage_bucket), ''), 'autodoc'),
          'storage_path', d.storage_path,
          'uploaded_at', d.uploaded_at,
          'uploaded_by', d.uploaded_by
        )
        FROM public.bodyshop_repair_card_documents d
        WHERE d.repair_card_id = b.id AND d.doc_key = 'doc_estimate'
        ORDER BY d.uploaded_at DESC NULLS LAST, d.id DESC
        LIMIT 1
      ),
      'job_card_document',
      (
        SELECT jsonb_build_object(
          'doc_key', d.doc_key,
          'file_name', d.file_name,
          'content_type', d.content_type,
          'drive_url', NULLIF(btrim(COALESCE(d.drive_url, '')), ''),
          'drive_file_id', NULLIF(btrim(COALESCE(d.drive_file_id, '')), ''),
          'storage_bucket', COALESCE(NULLIF(btrim(d.storage_bucket), ''), 'autodoc'),
          'storage_path', d.storage_path,
          'uploaded_at', d.uploaded_at,
          'uploaded_by', d.uploaded_by
        )
        FROM public.bodyshop_repair_card_documents d
        WHERE d.repair_card_id = b.id AND d.doc_key = 'doc_job_card'
        ORDER BY d.uploaded_at DESC NULLS LAST, d.id DESC
        LIMIT 1
      ),
      'uploaded_documents',
      COALESCE(
        (
          SELECT jsonb_agg(
            JSONB_BUILD_OBJECT(
              'doc_key', doc.doc_key,
              'file_name', doc.file_name,
              'uploaded_at', doc.uploaded_at
            )
            ORDER BY doc.doc_key
          )
          FROM public.bodyshop_repair_card_documents doc
          WHERE doc.repair_card_id = b.id
        ),
        '[]'::jsonb
      ),
      'intake_photo_count',
      (
        SELECT count(*)::int
        FROM public.bodyshop_intake_vehicle_photos p
        WHERE p.repair_card_id = b.id
           OR (b.reception_entry_id IS NOT NULL AND p.reception_entry_id = b.reception_entry_id)
      ),
      'settlement',
      (
        SELECT jsonb_build_object(
          'invoice_number', s.invoice_number,
          'invoice_date', s.invoice_date,
          'invoice_amount', s.invoice_amount,
          'do_amount', s.do_amount,
          'insurance_due_amount', s.insurance_due_amount,
          'customer_diff_amount', s.customer_diff_amount,
          'customer_remaining_amount', s.customer_remaining_amount,
          'do_payment_status', s.do_payment_status,
          'derived_payment_status', s.derived_payment_status
        )
        FROM public.bodyshop_settlements s
        WHERE s.repair_card_id = b.id
        LIMIT 1
      )
    )
  INTO v_row
  FROM public.bodyshop_repair_cards b
  WHERE b.id = v_card.id;

  RETURN v_row;
END;
$$;

-- ── 8) Activate v2 rule version ───────────────────────────────────────────────
UPDATE public.bodyshop_stage_rule_versions SET is_active = false WHERE rule_version = 'BODYSHOP-QUEUE-RULES-v1';
UPDATE public.bodyshop_stage_rule_versions SET is_active = true WHERE rule_version = 'BODYSHOP-QUEUE-RULES-v2';

-- ── 9) Intake photo / reception KM → operational recalc ──────────────────────
CREATE OR REPLACE FUNCTION public.trg_bodyshop_intake_photo_recompute_card()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
DECLARE
  v_rec_id integer;
  v_card_id integer;
BEGIN
  v_rec_id := COALESCE(NEW.reception_entry_id, OLD.reception_entry_id);
  IF v_rec_id IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;
  FOR v_card_id IN
    SELECT b.id FROM public.bodyshop_repair_cards b
    WHERE b.reception_entry_id = v_rec_id AND b.overall_status = 'active'
  LOOP
    PERFORM public.recompute_bodyshop_stage_worklist_projection_for_card(v_card_id, 1, 4, 'intake_photo_change');
    IF coalesce(current_setting('bodyshop.stage_reconcile_active', true), '0') <> '1' THEN
      PERFORM public.bodyshop_reconcile_repair_card_current_stage(v_card_id);
    END IF;
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_bodyshop_intake_photo_recompute_card ON public.bodyshop_intake_vehicle_photos;
CREATE TRIGGER trg_bodyshop_intake_photo_recompute_card
  AFTER INSERT OR DELETE ON public.bodyshop_intake_vehicle_photos
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_bodyshop_intake_photo_recompute_card();

CREATE OR REPLACE FUNCTION public.trg_bodyshop_reception_km_recompute_bodyshop_card()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
DECLARE
  v_card_id integer;
BEGIN
  IF NEW.km_reading IS NOT DISTINCT FROM OLD.km_reading THEN RETURN NEW; END IF;
  FOR v_card_id IN
    SELECT b.id FROM public.bodyshop_repair_cards b
    WHERE b.reception_entry_id = NEW.id AND b.overall_status = 'active'
  LOOP
    PERFORM public.recompute_bodyshop_stage_worklist_projection_for_card(v_card_id, 1, 4, 'reception_km_change');
    IF coalesce(current_setting('bodyshop.stage_reconcile_active', true), '0') <> '1' THEN
      PERFORM public.bodyshop_reconcile_repair_card_current_stage(v_card_id);
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bodyshop_reception_km_recompute_bodyshop_card ON public.service_reception_entries;
CREATE TRIGGER trg_bodyshop_reception_km_recompute_bodyshop_card
  AFTER UPDATE OF km_reading ON public.service_reception_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_bodyshop_reception_km_recompute_bodyshop_card();

-- Backfill runs in 20261203170100_bodyshop_operational_v2_backfill.sql (safe operator batch).
