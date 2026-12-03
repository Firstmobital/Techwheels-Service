-- Allow approved_parts / customer_approved edits at operational stage 9 (Survey tab UX).
-- Stage 10 operational milestone still requires finalized approved_parts evidence.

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
      'bodyshop_survey_manager_verified_at', 'bodyshop_survey_manager_verify_remark',
      'approved_parts', 'customer_approved'
    ) THEN 9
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