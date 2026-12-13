-- DBL-0216: step 2 "Estimate" item now needs the estimate file too.
-- Before: done when estimated_amount > 0. Now: estimated_amount > 0 AND an estimate file
-- (bodyshop_repair_card_documents.doc_key = 'doc_estimate') is on the car. The file is sent to the
-- surveyor with the re-inspection email (step 7).
-- Only the step a car is on is checked (move forward, automation, board), so cars already past
-- step 2 are not affected. No table or data change; the step 2 hint text is updated only if it is
-- still the original wording (a manager's own wording is kept).
-- Body below = production's bodyshop_step_item_auto (13 Dec 2026, identical to
-- 20261219100000_bodyshop_steps_v1_schema.sql) with only the 'estimate' line changed.

CREATE OR REPLACE FUNCTION public.bodyshop_step_item_auto(p_card public.bodyshop_repair_cards, p_key text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_n integer;
  v_min integer;
  v_aa_requested boolean;
  v_aa_done boolean;
  st public.bodyshop_settlements;
  v_dms numeric;
  v_jc text := upper(btrim(coalesce(p_card.job_card_no, '')));
  v_sent boolean;
BEGIN
  CASE p_key
  -- step 1
  WHEN 'receive_photos' THEN
    SELECT min_receive_photos INTO v_min FROM public.bodyshop_step_config WHERE id = 1;
    SELECT count(*) INTO v_n FROM public.bodyshop_intake_vehicle_photos ph
     WHERE ph.repair_card_id = p_card.id
        OR (p_card.reception_entry_id IS NOT NULL AND ph.reception_entry_id = p_card.reception_entry_id);
    RETURN v_n >= coalesce(v_min, 8);
  WHEN 'claim_form' THEN RETURN coalesce(p_card.doc_claim_form, false);
  WHEN 'job_card_no' THEN RETURN public.bodyshop_job_card_no_ok(p_card.job_card_no);
  WHEN 'customer_group' THEN RETURN p_card.customer_group IS NOT NULL;
  WHEN 'payment_type' THEN RETURN p_card.payment_type IS NOT NULL;
  WHEN 'promised_delivery' THEN RETURN public.bodyshop_promised_delivery_ok(p_card);
  -- step 2
  WHEN 'estimate' THEN
    -- DBL-0216: amount and the estimate file (PDF or photo)
    RETURN coalesce(p_card.estimated_amount, 0) > 0
      AND EXISTS (SELECT 1 FROM public.bodyshop_repair_card_documents d
                   WHERE d.repair_card_id = p_card.id AND d.doc_key = 'doc_estimate');
  WHEN 'customer_estimate_approval' THEN RETURN coalesce(p_card.customer_approved, false);
  -- step 3
  WHEN 'claim_intimation_no' THEN RETURN btrim(coalesce(p_card.claim_intimation_no, '')) <> '';
  -- step 4
  WHEN 'doc_rc' THEN RETURN coalesce(p_card.doc_rc, false);
  WHEN 'doc_dl' THEN RETURN coalesce(p_card.doc_dl, false);
  WHEN 'doc_policy' THEN RETURN coalesce(p_card.doc_insurance, false);
  WHEN 'survey_date' THEN RETURN p_card.survey_date IS NOT NULL;
  WHEN 'surveyor' THEN RETURN btrim(coalesce(p_card.surveyor_name, '')) <> '' AND btrim(coalesce(p_card.surveyor_contact, '')) <> '';
  WHEN 'approval_copy' THEN RETURN coalesce(p_card.doc_survey_approval, false);
  WHEN 'approved_amount' THEN RETURN coalesce(p_card.insurance_approved_amount, 0) > 0;
  WHEN 'approved_parts' THEN RETURN btrim(coalesce(p_card.approved_parts, '')) <> '';   -- phase 3/7: confirmed approval lines
  WHEN 'customer_told_share' THEN RETURN p_card.customer_told_share_at IS NOT NULL;
  -- step 5
  WHEN 'floor_team' THEN
    RETURN lower(btrim(coalesce(p_card.bodyshop_floor, ''))) IN ('floor 2', 'floor 3')
      AND EXISTS (SELECT 1 FROM public.bodyshop_assignments ba
                   WHERE ba.is_active = true
                     AND (ba.repair_card_id = p_card.id
                          OR (ba.repair_card_id IS NULL AND v_jc <> '' AND upper(btrim(coalesce(ba.job_card_number, ''))) = v_jc)));
  WHEN 'floor_roles_done' THEN
    RETURN lower(btrim(coalesce(p_card.floor_status, ''))) = 'completed'
      OR EXISTS (SELECT 1 FROM public.bodyshop_assignments ba
                  WHERE ba.is_active = true AND ba.bs_floor_completed_at IS NOT NULL
                    AND (ba.repair_card_id = p_card.id
                         OR (ba.repair_card_id IS NULL AND v_jc <> '' AND upper(btrim(coalesce(ba.job_card_number, ''))) = v_jc)));
  WHEN 'parts_received' THEN
    RETURN NOT EXISTS (SELECT 1 FROM public.bodyshop_parts_requests pr
                        WHERE pr.repair_card_id = p_card.id AND lower(coalesce(pr.status, '')) = 'ordered');
  WHEN 'extra_approvals_closed' THEN
    SELECT a.requested, a.done INTO v_aa_requested, v_aa_done FROM public.bodyshop_v2_aa_state(p_card) a;
    RETURN NOT coalesce(v_aa_requested, false) OR coalesce(v_aa_done, false);
  WHEN 'qc_passed' THEN RETURN lower(btrim(coalesce(p_card.qc_status, ''))) = 'pass';
  -- step 7
  WHEN 'reinspection_email' THEN
    -- ticks itself once the re-inspection email went out from the car screen
    -- (bodyshop_surveyor_emails, DBL-0209); hand tick when it was sent some other way.
    IF to_regclass('public.bodyshop_surveyor_emails') IS NOT NULL THEN
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.bodyshop_surveyor_emails e
                               WHERE e.repair_card_id = $1 AND e.kind = ''reinspection'' AND e.status = ''sent'')'
        INTO v_sent USING p_card.id;
      IF v_sent THEN RETURN true; END IF;
    END IF;
    RETURN NULL;
  WHEN 'reinspection' THEN
    RETURN lower(btrim(coalesce(p_card.reinspection_status, ''))) = 'completed'
      AND p_card.reinspection_at IS NOT NULL AND btrim(coalesce(p_card.reinspection_by, '')) <> '';
  -- step 6 (invoice lives in bodyshop_settlements; card billed_amount as fallback)
  WHEN 'invoice' THEN
    SELECT * INTO st FROM public.bodyshop_settlements s WHERE s.repair_card_id = p_card.id ORDER BY s.updated_at DESC NULLS LAST LIMIT 1;
    RETURN (btrim(coalesce(st.invoice_number, '')) <> '' AND st.invoice_date IS NOT NULL AND coalesce(st.invoice_amount, 0) > 0);
  WHEN 'invoice_copy' THEN
    RETURN EXISTS (SELECT 1 FROM public.bodyshop_repair_card_documents d
                    WHERE d.repair_card_id = p_card.id AND d.doc_key = 'doc_invoice');
  WHEN 'paint_consumables' THEN RETURN p_card.paint_material_amount IS NOT NULL AND p_card.consumables_amount IS NOT NULL;
  WHEN 'matches_dms' THEN
    -- the live DMS invoice wins (a revised DMS invoice must be matched again); the amount seen at save is the fallback
    SELECT * INTO st FROM public.bodyshop_settlements s WHERE s.repair_card_id = p_card.id ORDER BY s.updated_at DESC NULLS LAST LIMIT 1;
    SELECT d.total_invoice_amount INTO v_dms FROM public.bodyshop_latest_live_dms_invoice(p_card.job_card_no) d;
    v_dms := coalesce(v_dms, st.invoice_dms_amount_at_save);
    RETURN v_dms IS NOT NULL AND st.invoice_amount IS NOT NULL AND abs(st.invoice_amount - v_dms) < 1;
  -- step 8
  WHEN 'do_copy' THEN
    -- phase 7: a DO email for this claim arrived through the insurance mailbox feed
    -- (insurance_recon_events, matched by the recon matcher or by claim no.). Hand tick otherwise.
    IF coalesce((SELECT (cfg.do_email->>'attach_by_claim')::boolean FROM public.bodyshop_step_config cfg WHERE cfg.id = 1), true)
       AND EXISTS (
         SELECT 1 FROM public.insurance_recon_events e
          WHERE e.event_type = 'insurance_do'
            AND (e.claim_norm = public.normalize_insurance_claim_no(p_card.claim_intimation_no)
                 OR EXISTS (SELECT 1 FROM public.insurance_recon_claim_status s
                             WHERE s.match_key = e.match_key AND s.repair_card_id = p_card.id))) THEN
      RETURN true;
    END IF;
    RETURN NULL;
  WHEN 'do_amount' THEN RETURN p_card.do_amount IS NOT NULL;
  WHEN 'short_payment_reasons' THEN RETURN coalesce((public.bodyshop_short_payment_state(p_card.id)->>'ok')::boolean, false);
  -- step 9
  WHEN 'customer_payment' THEN
    RETURN lower(btrim(coalesce(p_card.customer_payment_status, ''))) = 'received'
      OR coalesce(p_card.customer_settlement_kind, '') = 'none';
  WHEN 'gate_pass' THEN
    RETURN p_card.reception_entry_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.accounts_gatepasses g
       WHERE g.reception_entry_id = p_card.reception_entry_id AND g.cancelled_at IS NULL);
  WHEN 'car_ready_wa' THEN
    -- phase 7: the "car ready" customer WhatsApp went out. Hand tick otherwise (e.g. sending switched off).
    IF EXISTS (SELECT 1 FROM public.bodyshop_alert_log a
                WHERE a.repair_card_id = p_card.id AND a.alert_type = 'customer_ready' AND a.status = 'sent') THEN
      RETURN true;
    END IF;
    RETURN NULL;
  ELSE
    RETURN NULL;   -- before_photos, after_photos, delivery_photo
  END CASE;
END $$;

UPDATE public.bodyshop_step_settings s
   SET required_items = (
         SELECT jsonb_agg(CASE WHEN it->>'key' = 'estimate' AND it->>'hint' = 'Estimate amount saved on the card'
                               THEN it || '{"hint":"Estimate amount and the estimate file (PDF or photo)"}'::jsonb
                               ELSE it END ORDER BY ord)
           FROM jsonb_array_elements(s.required_items) WITH ORDINALITY AS x(it, ord))
 WHERE s.step = 2
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.required_items) it
                WHERE it->>'key' = 'estimate' AND it->>'hint' = 'Estimate amount saved on the card');
