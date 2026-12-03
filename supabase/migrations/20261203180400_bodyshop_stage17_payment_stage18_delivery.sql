-- After DO Status (16): stage 17 = Payment until DO+customer settled; stage 18 = Delivery.

CREATE OR REPLACE FUNCTION public.customer_bodyshop_stage_label(p_stage integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_stage
    WHEN 1 THEN 'Vehicle Receiving'
    WHEN 2 THEN 'Receiving Photos'
    WHEN 3 THEN 'Job Card'
    WHEN 4 THEN 'Customer Group'
    WHEN 5 THEN 'Documentation'
    WHEN 6 THEN 'Estimation'
    WHEN 7 THEN 'Estimation Approval'
    WHEN 8 THEN 'Claim Intimation'
    WHEN 9 THEN 'Survey'
    WHEN 10 THEN 'Assign Floor'
    WHEN 11 THEN 'Floor Assignment'
    WHEN 12 THEN 'Additional Approval'
    WHEN 13 THEN 'Quality Check'
    WHEN 14 THEN 'Re-Inspection'
    WHEN 15 THEN 'Billing'
    WHEN 16 THEN 'DO Status'
    WHEN 17 THEN 'Payment'
    WHEN 18 THEN 'Delivery'
    ELSE 'In progress'
  END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_v2_min_stage_for_column(p_column text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_column = 'customer_type' THEN 1
    WHEN p_column = 'customer_group_wa_sent_at' THEN 4
    WHEN p_column LIKE 'doc\_%' THEN 5
    WHEN p_column IN ('estimated_amount', 'estimation_by', 'estimation_at') THEN 6
    WHEN p_column = 'estimation_approved_by' THEN 7
    WHEN p_column IN ('claim_intimation_no', 'surveyor_name', 'surveyor_contact') THEN 8
    WHEN p_column IN (
      'survey_date', 'survey_status', 'survey_hold_reason',
      'survay_info_by', 'survay_info_at', 'survay_info_updated_by', 'survay_info_updated_at',
      'customer_survey_approval_status', 'customer_survey_rejection_reason', 'customer_survey_decided_at',
      'bodyshop_survey_manager_verify_status', 'bodyshop_survey_manager_verified_by',
      'bodyshop_survey_manager_verified_at', 'bodyshop_survey_manager_verify_remark',
      'approved_parts', 'customer_approved'
    ) THEN 9
    WHEN p_column IN ('bodyshop_floor', 'bodyshop_floor_since_at') THEN 10
    WHEN p_column IN (
      'additional_approval', 'floor_status', 'floor_hold_reason',
      'denter_name', 'denter_code', 'painter_name', 'painter_code', 'technician_name', 'technician_code'
    ) THEN 11
    WHEN p_column IN ('qc_status', 'qc_checked_by', 'qc_checked_at', 'qc_passed_by', 'qc_passed_at', 'qc_fail_reason') THEN 13
    WHEN p_column IN ('reinspection_status', 'reinspection_type', 'reinspection_by', 'reinspection_at') THEN 14
    WHEN p_column IN ('parts_entry_status', 'billed_amount') THEN 15
    WHEN p_column IN ('do_status', 'do_amount') THEN 16
    WHEN p_column IN (
      'payment_status', 'payment_slip_url', 'do_payment_status', 'customer_payment_status',
      'customer_settlement_kind', 'customer_diff_amount'
    ) THEN 17
    WHEN p_column IN ('delivery_status', 'delivery_marked_by', 'delivery_marked_at') THEN 18
    ELSE 0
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
    v_jc := upper(btrim(COALESCE(p_card.job_card_no, '')));
    v_reg := upper(btrim(COALESCE(p_card.reg_number, '')));
    RETURN p_card.customer_group_wa_sent_at IS NOT NULL
      OR (
        v_ct IN ('individual', 'firm', 'cash', 'foc')
        AND COALESCE(p_has_km, false)
        AND COALESCE(p_intake_photo_count, 0) > 0
        AND v_jc <> '' AND (v_reg = '' OR v_jc <> v_reg)
      );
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
    RETURN p_card.survey_date IS NOT NULL
      AND v_survey_status IN ('hold', 'approved')
      AND v_hold_ok;
  ELSIF p_stage = 10 THEN
    v_floor_assigned := lower(btrim(COALESCE(p_card.bodyshop_floor, ''))) IN ('floor 2', 'floor 3');
    RETURN v_floor_assigned;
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
    RETURN lower(btrim(COALESCE(p_card.do_payment_status, ''))) = 'received'
      AND lower(btrim(COALESCE(p_card.customer_payment_status, ''))) = 'received';
  ELSIF p_stage = 18 THEN
    RETURN lower(btrim(COALESCE(p_card.delivery_status, ''))) = 'done';
  END IF;
  RETURN false;
END;
$$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT id FROM public.bodyshop_repair_cards
    WHERE overall_status = 'active'
      AND COALESCE(operational_stage, current_stage, 1) >= 16
  LOOP
    PERFORM public.bodyshop_apply_operational_stage(r.id, NULL, 'stage17_payment_stage18_delivery');
    PERFORM public.recompute_bodyshop_stage_worklist_projection_for_card(r.id);
  END LOOP;
END;
$$;