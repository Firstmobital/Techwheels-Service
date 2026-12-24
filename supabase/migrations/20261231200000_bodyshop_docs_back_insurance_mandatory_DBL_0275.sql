-- DBL-0275: Repair Tracker. For insurance cars (customer type individual / firm), the document stage (old stage 5)
-- now also needs, before the car can go on to the floor:
--   * RC (back), Driving licence (back) and Aadhaar (back) approved (front sides, claim form, policy and PAN were
--     already needed);
--   * insurance company, policy no. and policy valid till filled in.
-- Cash / FOC cars still need no documents. Waived cards (pre_billing_stages_waived_at) are unchanged.
--
-- No car moves back. The stage pointer is recomputed as "first stage not done", so every card that has already
-- passed stage 5 when this runs is written once into a new list, bodyshop_docs_rule_v2_exempt, and the new items are
-- not asked of those cards. The list is filled only here (no app role may write it), so a later save, a restore or a
-- client-set stage can neither move such a car back nor let a new car skip the check.
--
-- Also: approving a back side or saving the insurance details now triggers the stage recompute (the projection
-- trigger's column list gains the six columns), so a car waiting only on these moves on at once.
--
-- New table + its rows, CREATE OR REPLACE of one function and one trigger. No existing data is changed.
-- Rollback: supabase/sql_checks/rollback/bodyshop_docs_back_insurance_mandatory_rollback_DBL_0275.sql

SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.bodyshop_docs_rule_v2_exempt (
  repair_card_id integer PRIMARY KEY REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  stage_at_deploy integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.bodyshop_docs_rule_v2_exempt IS
  'DBL-0275: cards already past old stage 5 when RC/DL/Aadhaar back sides and insurance details became mandatory; they are not asked for them. Filled once by the migration.';
ALTER TABLE public.bodyshop_docs_rule_v2_exempt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_docs_rule_v2_exempt FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public.bodyshop_docs_rule_v2_exempt FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public.bodyshop_docs_rule_v2_exempt FROM authenticated';
    EXECUTE 'GRANT SELECT ON public.bodyshop_docs_rule_v2_exempt TO authenticated';
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'bodyshop_docs_rule_v2_exempt' AND policyname = 'bodyshop_docs_rule_v2_exempt_read') THEN
      EXECUTE 'CREATE POLICY bodyshop_docs_rule_v2_exempt_read ON public.bodyshop_docs_rule_v2_exempt FOR SELECT TO authenticated USING (true)';
    END IF;
  END IF;
END $$;

INSERT INTO public.bodyshop_docs_rule_v2_exempt (repair_card_id, stage_at_deploy)
SELECT c.id, c.operational_stage
  FROM public.bodyshop_repair_cards c
 WHERE COALESCE(c.operational_stage, 0) > 5
ON CONFLICT (repair_card_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.bodyshop_v2_stage_done(p_stage integer, p_card bodyshop_repair_cards, p_has_km boolean, p_intake_photo_count integer, p_floor_completed boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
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
  v_new_items boolean;
BEGIN
  IF p_card.pre_billing_stages_waived_at IS NOT NULL AND p_stage BETWEEN 1 AND 14 THEN
    RETURN true;
  END IF;

  v_ct := lower(btrim(COALESCE(p_card.customer_type, '')));
  v_no_docs := v_ct IN ('cash', 'foc');

  IF p_stage = 1 THEN
    RETURN v_ct IN ('individual', 'firm', 'cash', 'foc') AND COALESCE(p_has_km, false)
      AND public.bodyshop_promised_delivery_ok(p_card);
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
        AND public.bodyshop_promised_delivery_ok(p_card)
        AND COALESCE(p_intake_photo_count, 0) > 0
        AND v_jc <> '' AND (v_reg = '' OR v_jc <> v_reg)
      );
  ELSIF p_stage = 5 THEN
    IF v_no_docs THEN RETURN true; END IF;
    IF v_ct NOT IN ('individual', 'firm', 'cash', 'foc') THEN RETURN false; END IF;
    -- DBL-0275: back sides and insurance details; not asked of a card already past stage 5 at deploy (no moving back)
    v_new_items := EXISTS (SELECT 1 FROM public.bodyshop_docs_rule_v2_exempt x WHERE x.repair_card_id = p_card.id)
      OR (
        COALESCE(p_card.doc_rc_back, false)
        AND COALESCE(p_card.doc_dl_back, false)
        AND COALESCE(p_card.doc_aadhaar_back, false)
        AND btrim(COALESCE(p_card.insurance_company, '')) <> ''
        AND btrim(COALESCE(p_card.insurance_policy_no, '')) <> ''
        AND p_card.insurance_valid_date IS NOT NULL
      );
    IF v_ct = 'individual' THEN
      RETURN COALESCE(p_card.doc_claim_form, false)
        AND COALESCE(p_card.doc_rc, false)
        AND COALESCE(p_card.doc_insurance, false)
        AND COALESCE(p_card.doc_dl, false)
        AND COALESCE(p_card.doc_aadhaar, false)
        AND COALESCE(p_card.doc_pan, false)
        AND v_new_items;
    ELSIF v_ct = 'firm' THEN
      RETURN COALESCE(p_card.doc_claim_form, false)
        AND COALESCE(p_card.doc_rc, false)
        AND COALESCE(p_card.doc_insurance, false)
        AND COALESCE(p_card.doc_dl, false)
        AND COALESCE(p_card.doc_aadhaar, false)
        AND COALESCE(p_card.doc_pan, false)
        AND COALESCE(p_card.doc_gst, false)
        AND COALESCE(p_card.doc_company_pan, false)
        AND COALESCE(p_card.doc_bank_detail, false)
        AND v_new_items;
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
$function$;

-- The projection trigger: same as before plus doc_rc_back, doc_dl_back, doc_aadhaar_back, insurance_company,
-- insurance_policy_no, insurance_valid_date (so approving a back side recomputes the stage at once).
DO $$
BEGIN
  IF to_regprocedure('public.trg_bodyshop_stage_worklist_projection_card_change()') IS NOT NULL THEN
    EXECUTE $t$
CREATE OR REPLACE TRIGGER trg_bodyshop_stage_worklist_projection_card_change AFTER INSERT OR UPDATE OF overall_status, operational_stage, current_stage, current_stage_name, customer_type, customer_group_wa_sent_at, pre_billing_stages_waived_at, doc_claim_form, doc_rc, doc_insurance, doc_dl, doc_aadhaar, doc_pan, doc_kyc, doc_gst, doc_company_pan, doc_bank_detail, doc_rc_back, doc_dl_back, doc_aadhaar_back, insurance_company, insurance_policy_no, insurance_valid_date, estimated_amount, estimation_approved_by, claim_intimation_no, survey_date, survey_status, survey_hold_reason, customer_survey_approval_status, customer_survey_rejection_reason, doc_survey_approval, bodyshop_survey_manager_verify_status, approved_parts, additional_approval, bodyshop_floor, floor_status, floor_hold_reason, qc_status, reinspection_status, parts_entry_status, billed_amount, do_status, do_amount, do_payment_status, customer_payment_status, delivery_status ON public.bodyshop_repair_cards FOR EACH ROW EXECUTE FUNCTION trg_bodyshop_stage_worklist_projection_card_change()
    $t$;
  END IF;
END $$;
