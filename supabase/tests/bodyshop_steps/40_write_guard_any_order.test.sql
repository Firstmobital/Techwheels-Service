-- DBL-0215: intake, documents, estimate, claim and survey columns can be saved in any order; floor and later
-- still wait for the old stages. Uses production's write-guard trigger function (copied below, unchanged) with a
-- stub stage resolver that reads operational_stage, so each test sets the stage it needs.
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;

CREATE TEMP TABLE _results (n serial, name text, passed boolean);
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;
-- true when the update is refused by the write guard
CREATE OR REPLACE FUNCTION pg_temp.refused(p_sql text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN others THEN
  IF sqlerrm LIKE 'bodyshop_operational_write_guard:%' THEN RETURN true; END IF;
  RAISE;
END $$;

-- production pieces the guard needs (stubbed where they only feed it a stage) ------------------------
CREATE TABLE IF NOT EXISTS public.bodyshop_stage_rule_versions (rule_version text PRIMARY KEY, is_active boolean);
INSERT INTO public.bodyshop_stage_rule_versions VALUES ('BODYSHOP-QUEUE-RULES-v2', true)
  ON CONFLICT (rule_version) DO UPDATE SET is_active = true;
CREATE OR REPLACE FUNCTION public.bodyshop_resolve_operational_stage(p_card public.bodyshop_repair_cards)
  RETURNS integer LANGUAGE sql STABLE AS $$ SELECT coalesce(p_card.operational_stage, 1) $$;
CREATE OR REPLACE FUNCTION public.bodyshop_v2_billing_domain_active(p_card public.bodyshop_repair_cards)
  RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;

-- production trigger function, unchanged (pg_get_functiondef on jmdndcphkmaljhwgzqxq, 13 Dec 2026)
CREATE OR REPLACE FUNCTION public.enforce_bodyshop_operational_stage_v2_field_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
$function$;
DROP TRIGGER IF EXISTS trg_test_write_guard ON public.bodyshop_repair_cards;
CREATE TRIGGER trg_test_write_guard BEFORE UPDATE ON public.bodyshop_repair_cards
  FOR EACH ROW EXECUTE FUNCTION public.enforce_bodyshop_operational_stage_v2_field_guard();

-- a freshly received car: old stage 1 ------------------------------------------------------------------
INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_type, operational_stage, overall_status)
VALUES (9150, 'JC-TEST-GUARD-0000000000001', 'RJ14ZZ0001', 'individual', 1, 'active');

SELECT pg_temp.ok(NOT pg_temp.refused($$UPDATE bodyshop_repair_cards SET doc_claim_form = true WHERE id = 9150$$), 'stage 1: claim form can be ticked');
SELECT pg_temp.ok(NOT pg_temp.refused($$UPDATE bodyshop_repair_cards SET doc_rc = true, doc_dl = true, doc_insurance = true WHERE id = 9150$$), 'stage 1: RC, DL, policy can be ticked');
SELECT pg_temp.ok(NOT pg_temp.refused($$UPDATE bodyshop_repair_cards SET doc_rejected_keys = '["doc_pan::blurred"]'::jsonb WHERE id = 9150$$), 'stage 1: a document can be rejected');
SELECT pg_temp.ok(NOT pg_temp.refused($$UPDATE bodyshop_repair_cards SET estimated_amount = 45000, estimation_by = 'sa', estimation_at = now() WHERE id = 9150$$), 'stage 1: estimate can be saved (Aadhaar / PAN not approved)');
SELECT pg_temp.ok(NOT pg_temp.refused($$UPDATE bodyshop_repair_cards SET estimation_approved_by = 'sa' WHERE id = 9150$$), 'stage 1: estimate can be approved');
SELECT pg_temp.ok(NOT pg_temp.refused($$UPDATE bodyshop_repair_cards SET claim_intimation_no = 'CLM-1', surveyor_name = 'S', surveyor_contact = '9000000000' WHERE id = 9150$$), 'stage 1: claim no. and surveyor can be saved');
SELECT pg_temp.ok(NOT pg_temp.refused($$UPDATE bodyshop_repair_cards SET survey_date = current_date, survey_status = 'approved', survay_info_by = 'c', survay_info_at = now() WHERE id = 9150$$), 'stage 1: survey can be saved');
SELECT pg_temp.ok(NOT pg_temp.refused($$UPDATE bodyshop_repair_cards SET customer_survey_approval_status = 'pending', doc_survey_approval = false, approved_parts = 'Bumper' WHERE id = 9150$$), 'stage 1: approval copy and approved parts can be saved');

-- floor and later still wait for the old stages
SELECT pg_temp.ok(pg_temp.refused($$UPDATE bodyshop_repair_cards SET bodyshop_floor = 'Floor 2' WHERE id = 9150$$), 'stage 1: floor still refused');
SELECT pg_temp.ok(pg_temp.refused($$UPDATE bodyshop_repair_cards SET floor_status = 'in_progress' WHERE id = 9150$$), 'stage 1: floor work still refused');
SELECT pg_temp.ok(pg_temp.refused($$UPDATE bodyshop_repair_cards SET reinspection_status = 'completed' WHERE id = 9150$$), 'stage 1: re-inspection still refused');
SELECT pg_temp.ok(pg_temp.refused($$UPDATE bodyshop_repair_cards SET billed_amount = 1000 WHERE id = 9150$$), 'stage 1: billing still refused');
SELECT pg_temp.ok(pg_temp.refused($$UPDATE bodyshop_repair_cards SET bodyshop_floor = 'Floor 2' WHERE id = 9150$$)
                  AND (SELECT bodyshop_floor IS NULL FROM bodyshop_repair_cards WHERE id = 9150), 'stage 1: refused floor change not saved');

UPDATE public.bodyshop_repair_cards SET operational_stage = 9 WHERE id = 9150;
SELECT pg_temp.ok(pg_temp.refused($$UPDATE bodyshop_repair_cards SET bodyshop_floor = 'Floor 2' WHERE id = 9150$$), 'stage 9: floor still refused');
UPDATE public.bodyshop_repair_cards SET operational_stage = 10 WHERE id = 9150;
SELECT pg_temp.ok(NOT pg_temp.refused($$UPDATE bodyshop_repair_cards SET bodyshop_floor = 'Floor 2', bodyshop_floor_since_at = now() WHERE id = 9150$$), 'stage 10: floor allowed as before');
SELECT pg_temp.ok(pg_temp.refused($$UPDATE bodyshop_repair_cards SET qc_status = 'fail', qc_fail_reason = 'x' WHERE id = 9150$$), 'stage 10: QC still refused (opens at 11 on a fail, 13 otherwise)');

-- unchanged values never trip the guard; other columns keep their stage
SELECT pg_temp.ok(bodyshop_v2_min_stage_for_column('doc_survey_approval') = 1
                  AND bodyshop_v2_min_stage_for_column('estimation_approved_by') = 1
                  AND bodyshop_v2_min_stage_for_column('approved_parts') = 1
                  AND bodyshop_v2_min_stage_for_column('bodyshop_floor') = 10
                  AND bodyshop_v2_min_stage_for_column('additional_approval') = 11
                  AND bodyshop_v2_min_stage_for_column('qc_status') = 13
                  AND bodyshop_v2_min_stage_for_column('reinspection_at') = 14
                  AND bodyshop_v2_min_stage_for_column('do_amount') = 16
                  AND bodyshop_v2_min_stage_for_column('delivery_status') = 18
                  AND bodyshop_v2_min_stage_for_column('remarks') = 0, 'column stages: open before the floor, unchanged after');

\o
SELECT count(*) AS write_guard_checks_passed FROM _results WHERE passed;
ROLLBACK;
