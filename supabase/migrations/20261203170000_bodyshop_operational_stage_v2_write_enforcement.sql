-- BODYSHOP-QUEUE-RULES-v2: block mutations on fields belonging to stages after operational stage.
-- Preserves existing billing/settlement facts; admin waiver + internal sync bypass via session flags.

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
      'survey_date', 'survey_status', 'survey_hold_reason', 'bodyshop_floor', 'bodyshop_floor_since_at',
      'survay_info_by', 'survay_info_at', 'survay_info_updated_by', 'survay_info_updated_at',
      'customer_survey_approval_status', 'customer_survey_rejection_reason', 'customer_survey_decided_at',
      'bodyshop_survey_manager_verify_status', 'bodyshop_survey_manager_verified_by',
      'bodyshop_survey_manager_verified_at', 'bodyshop_survey_manager_verify_remark'
    ) THEN 9
    WHEN p_column IN ('approved_parts', 'customer_approved') THEN 10
    WHEN p_column IN (
      'additional_approval', 'floor_status', 'floor_hold_reason',
      'denter_name', 'denter_code', 'painter_name', 'painter_code', 'technician_name', 'technician_code'
    ) THEN 11
    WHEN p_column IN ('qc_status', 'qc_checked_by', 'qc_checked_at', 'qc_passed_by', 'qc_passed_at', 'qc_fail_reason') THEN 13
    WHEN p_column IN ('reinspection_status', 'reinspection_type', 'reinspection_by', 'reinspection_at') THEN 14
    WHEN p_column IN ('parts_entry_status', 'billed_amount') THEN 15
    WHEN p_column IN ('do_status', 'do_amount') THEN 16
    WHEN p_column IN ('delivery_status', 'delivery_marked_by', 'delivery_marked_at') THEN 17
    WHEN p_column IN ('payment_status', 'payment_slip_url') THEN 18
    ELSE 0
  END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_v2_billing_domain_active(p_card public.bodyshop_repair_cards)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT p_card.pre_billing_stages_waived_at IS NOT NULL
    OR p_card.billed_amount IS NOT NULL
    OR lower(btrim(COALESCE(p_card.parts_entry_status, ''))) = 'billed';
$$;

CREATE OR REPLACE FUNCTION public.enforce_bodyshop_operational_stage_v2_field_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_v2 boolean := false;
  v_op integer;
  v_min integer;
  v_required integer;
  v_col text;
  v_old jsonb;
  v_new jsonb;
  v_key text;
  v_qc_fail boolean;
BEGIN
  SELECT COALESCE(
    (SELECT is_active FROM public.bodyshop_stage_rule_versions WHERE rule_version = 'BODYSHOP-QUEUE-RULES-v2' LIMIT 1),
    false
  ) INTO v_v2;
  IF NOT v_v2 THEN RETURN NEW; END IF;
  IF coalesce(current_setting('bodyshop.bypass_operational_write_guard', true), '0') = '1' THEN RETURN NEW; END IF;
  IF coalesce(current_setting('bodyshop.stage_reconcile_active', true), '0') = '1' THEN RETURN NEW; END IF;
  IF coalesce(current_setting('bodyshop.operational_sync_active', true), '0') = '1' THEN RETURN NEW; END IF;

  v_op := public.bodyshop_resolve_operational_stage(OLD);
  v_qc_fail := lower(btrim(COALESCE(NEW.qc_status, OLD.qc_status, ''))) = 'fail';

  v_old := to_jsonb(OLD);
  v_new := to_jsonb(NEW);

  FOR v_key IN SELECT jsonb_object_keys(v_new) LOOP
    IF v_key IN (
      'updated_at', 'id', 'created_at', 'created_by', 'sa_name', 'sa_employee_code', 'branch',
      'customer_name', 'customer_phone', 'insurance_policy_no', 'insurance_company', 'insurance_type',
      'insurance_valid_date', 'reg_number', 'job_card_no', 'reception_entry_id', 'received_at',
      'overall_status', 'delivered_at', 'operational_stage', 'current_stage', 'current_stage_name',
      'pre_billing_stages_waived_at',
      'do_payment_status', 'customer_payment_status', 'customer_settlement_kind', 'customer_diff_amount', 'payment_status'
    ) THEN
      CONTINUE;
    END IF;

    IF (v_new -> v_key) IS NOT DISTINCT FROM (v_old -> v_key) THEN CONTINUE; END IF;

    v_min := public.bodyshop_v2_min_stage_for_column(v_key);
    IF v_min = 0 THEN CONTINUE; END IF;

    v_required := v_min;
    IF v_min = 13 AND v_qc_fail THEN v_required := 11; END IF;
    IF v_min >= 15 AND public.bodyshop_v2_billing_domain_active(OLD) THEN
      v_required := LEAST(v_required, v_op);
    END IF;

    IF v_op < v_required THEN
      RAISE EXCEPTION 'bodyshop_operational_write_guard: cannot update % while operational stage is % (requires stage %)',
        v_key, v_op, v_required
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bodyshop_operational_stage_v2_field_guard ON public.bodyshop_repair_cards;
CREATE TRIGGER trg_bodyshop_operational_stage_v2_field_guard
  BEFORE UPDATE ON public.bodyshop_repair_cards
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_bodyshop_operational_stage_v2_field_guard();

-- Note: bodyshop_admin_waive_pre_billing_stages sets stage_reconcile_active; field guard respects that flag.