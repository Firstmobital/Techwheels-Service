-- Fix bodyshop_v2_aa_state compositet typing for stage_done/applicable callers.

DROP FUNCTION IF EXISTS public.bodyshop_v2_aa_state(public.bodyshop_repair_cards);

CREATE OR REPLACE FUNCTION public.bodyshop_v2_aa_state(p_card public.bodyshop_repair_cards)
RETURNS TABLE(requested boolean, done boolean)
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
  v_requested boolean := false;
  v_done boolean := true;
BEGIN
  v_aa_text := btrim(COALESCE(p_card.additional_approval, ''));
  IF v_aa_text <> '' THEN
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
      v_requested := v_part_count > 0;
      IF v_requested THEN
        v_legacy_status := lower(btrim(COALESCE(v_aa #>> '{decision,status}', 'pending')));
        IF jsonb_typeof(v_aa #> '{decision,parts}') = 'array' THEN
          FOR v_idx IN 0..(v_part_count - 1) LOOP
            v_st := lower(btrim(COALESCE(v_aa #> '{decision,parts}' -> v_idx ->> 'status', v_legacy_status)));
            IF v_st IN ('', 'pending') THEN v_pending := v_pending + 1; END IF;
          END LOOP;
        ELSIF v_legacy_status = 'pending' THEN
          v_pending := v_part_count;
        END IF;
        v_done := v_pending = 0;
      ELSE
        v_st := lower(btrim(COALESCE(v_aa #>> '{decision,status}', '')));
        IF v_st IN ('approved', 'rejected') THEN
          v_requested := true;
          v_done := true;
        ELSIF v_st = 'pending' THEN
          v_requested := true;
          v_done := false;
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      v_requested := true;
      v_done := false;
    END;
  END IF;
  requested := v_requested;
  done := v_done;
  RETURN NEXT;
END;
$$;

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
    SELECT a.requested, a.done INTO v_aa_requested, v_aa_done
    FROM public.bodyshop_v2_aa_state(p_card) a;
    RETURN COALESCE(p_floor_completed, false) AND (NOT COALESCE(v_aa_requested, false) OR COALESCE(v_aa_done, true));
  ELSIF p_stage = 12 THEN
    SELECT a.requested, a.done INTO v_aa_requested, v_aa_done
    FROM public.bodyshop_v2_aa_state(p_card) a;
    IF NOT COALESCE(v_aa_requested, false) THEN RETURN true; END IF;
    RETURN COALESCE(v_aa_done, false);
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
  v_requested boolean;
  v_done boolean;
BEGIN
  IF p_stage < 1 OR p_stage > 18 THEN RETURN false; END IF;
  v_ct := lower(btrim(COALESCE(p_card.customer_type, '')));
  IF p_stage = 8 AND v_ct IN ('cash', 'foc') THEN RETURN false; END IF;
  IF p_stage = 12 THEN
    SELECT a.requested, a.done INTO v_requested, v_done FROM public.bodyshop_v2_aa_state(p_card) a;
    IF NOT COALESCE(v_requested, false) OR COALESCE(v_done, false) THEN RETURN false; END IF;
    RETURN true;
  END IF;
  RETURN true;
END;
$$;