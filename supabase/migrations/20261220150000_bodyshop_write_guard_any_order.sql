-- DBL-0215: 9-step tracker — intake, estimate, claim and survey details can be saved in any order.
--
-- The old 18 operational stages still drive the field write guard (enforce_bodyshop_operational_stage_v2_field_guard):
-- a column can only change once the card's resolved stage reaches the column's minimum stage. With the 9-step
-- tracker that order is wrong: documents (old stage 5) were refused until KM, promised date, photos and the job card
-- were in, the estimate (old stage 6) until Aadhaar and PAN were approved, the claim number (old stage 8) until the
-- estimate was approved, and the survey (old stage 9) until the claim number was in. The 9-step checklist decides
-- when a car moves on, so these columns may now be saved from receiving (minimum stage 1):
--   documents (doc_*), customer group WhatsApp, estimate + estimate approval, claim intimation no. + surveyor,
--   survey date / status / hold remark, customer approval of the approval copy, manager verify, approved parts.
-- Unchanged: floor (10) and everything after it (floor work 11, QC 13, re-inspection 14, billing 15–18), so a car
-- still reaches the floor only after the old stages 1–9 are done, exactly as before.
--
-- Only this one function changes (same name, arguments and result). No table, trigger or data changes.
-- The web and mobile apps mirror the same rule in src/lib/bodyshopOperationalWriteGuard.ts.
-- Safe to re-run.

CREATE OR REPLACE FUNCTION public.bodyshop_v2_min_stage_for_column(p_column text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE
    WHEN p_column = 'customer_type' THEN 1
    -- 9-step tracker (DBL-0215): any order from receiving
    WHEN p_column = 'customer_group_wa_sent_at' THEN 1
    WHEN p_column LIKE 'doc\_%' THEN 1
    WHEN p_column IN ('estimated_amount', 'estimation_by', 'estimation_at', 'estimation_approved_by') THEN 1
    WHEN p_column IN ('claim_intimation_no', 'surveyor_name', 'surveyor_contact') THEN 1
    WHEN p_column IN (
      'survey_date', 'survey_status', 'survey_hold_reason',
      'survay_info_by', 'survay_info_at', 'survay_info_updated_by', 'survay_info_updated_at',
      'customer_survey_approval_status', 'customer_survey_rejection_reason', 'customer_survey_decided_at',
      'bodyshop_survey_manager_verify_status', 'bodyshop_survey_manager_verified_by',
      'bodyshop_survey_manager_verified_at', 'bodyshop_survey_manager_verify_remark',
      'approved_parts', 'customer_approved'
    ) THEN 1
    -- unchanged from here on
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
$function$;

COMMENT ON FUNCTION public.bodyshop_v2_min_stage_for_column(text) IS
  'Old operational stage a card must reach before this column may change (write guard). DBL-0215: intake, documents, estimate, claim and survey columns are open from stage 1 (9-step tracker, any order); floor and later unchanged.';
