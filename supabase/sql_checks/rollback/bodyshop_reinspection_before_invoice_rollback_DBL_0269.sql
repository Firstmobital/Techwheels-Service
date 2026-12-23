-- Rollback for DBL-0269 (re-inspection before the invoice). Run by hand, only if asked.
-- Puts back step order 6 = invoice, 7 = re-inspection and the earlier function bodies.
-- Keeps the two new card columns, their values, the new RPC and the template (nothing deleted).
SET LOCAL lock_timeout = '10s';

-- swap the settings rows back (only while 6 is re-inspection)
UPDATE public.bodyshop_step_settings a
   SET label = b.label, owner_label = b.owner_label, owner_roles = b.owner_roles, limit_minutes = b.limit_minutes,
       applies_to = b.applies_to, waiting_on_insurer = b.waiting_on_insurer, required_items = b.required_items, updated_at = now()
  FROM public.bodyshop_step_settings b
 WHERE a.step IN (6, 7) AND b.step = 13 - a.step
   AND EXISTS (SELECT 1 FROM public.bodyshop_step_settings s6, jsonb_array_elements(s6.required_items) it
                WHERE s6.step = 6 AND it->>'key' = 'reinspection');

CREATE OR REPLACE FUNCTION public.bodyshop_step_for_stage(p_stage integer, p_payment_type text DEFAULT NULL)
RETURNS smallint LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE
    WHEN coalesce(p_payment_type, 'insurance') IN ('cash','foc') THEN
      CASE
        WHEN p_stage IS NULL OR p_stage <= 5 THEN 1
        WHEN p_stage <= 7 THEN 2
        WHEN p_stage <= 13 THEN 5      -- 8 intimation / 9 survey never apply to cash/FOC
        WHEN p_stage <= 15 THEN 6      -- 14 re-inspection / 15 invoice → invoice
        ELSE 9                         -- 16 DO skipped
      END
    ELSE
      CASE
        WHEN p_stage IS NULL OR p_stage <= 5 THEN 1
        WHEN p_stage <= 7 THEN 2
        WHEN p_stage = 8 THEN 3
        WHEN p_stage = 9 THEN 4
        WHEN p_stage <= 13 THEN 5
        WHEN p_stage IN (14, 15) THEN 6
        WHEN p_stage = 16 THEN 8
        ELSE 9
      END
  END)::smallint
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_step_can_act(p_card_id integer, p_step integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_module_modify('bodyshop_repair')
      OR (p_step IN (6, 8, 9) AND public.bodyshop_settlement_can_capture_billing(p_card_id)) $$;

CREATE OR REPLACE FUNCTION public.bodyshop_step_accounts_move_on(p_card_id integer, p_from integer, p_to integer, p_source text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k public.bodyshop_repair_cards;
BEGIN
  IF p_from NOT IN (6, 8, 9) OR NOT public.bodyshop_settlement_can_capture_billing(p_card_id) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND OR k.overall_status <> 'active' OR k.step IS DISTINCT FROM p_from::smallint
     OR p_to IS DISTINCT FROM public.bodyshop_step_neighbour(p_from, k.payment_type, 1)
     OR jsonb_array_length(public.bodyshop_step_missing_for_card(k, p_from)) > 0 THEN
    RAISE EXCEPTION 'step move not allowed' USING ERRCODE = '23514';
  END IF;
  PERFORM set_config('bodyshop.step_manual', '1', true);
  PERFORM set_config('bodyshop.step_move_source', CASE WHEN p_source IN ('app', 'web') THEN p_source ELSE 'web' END, true);
  PERFORM set_config('bodyshop.step_move_reason', '', true);
  UPDATE public.bodyshop_repair_cards SET step = p_to WHERE id = p_card_id;
  PERFORM set_config('bodyshop.step_manual', '0', true);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_update_step_settings(
  p_step integer,
  p_limit_minutes integer DEFAULT NULL,
  p_applies_to text[] DEFAULT NULL,
  p_required_items jsonb DEFAULT NULL,
  p_owner_roles text[] DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.bodyshop_is_step_manager() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can change Settings.');
  END IF;
  IF p_step NOT BETWEEN 1 AND 9 THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown step.'); END IF;
  IF p_limit_minutes IS NOT NULL AND p_limit_minutes <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Time limit must be more than 0.');
  END IF;
  IF p_required_items IS NOT NULL AND (jsonb_typeof(p_required_items) <> 'array' OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_required_items) it
        WHERE coalesce(it->>'key', '') = '' OR coalesce(it->>'label', '') = '')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Each checklist item needs a key and a label.');
  END IF;
  IF p_step IN (1, 2, 5, 6, 9) AND p_applies_to IS NOT NULL AND NOT (p_applies_to @> ARRAY['insurance','cash','foc']) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Steps 1, 2, 5, 6 and 9 apply to every payment type.');
  END IF;
  UPDATE public.bodyshop_step_settings
     SET limit_minutes = coalesce(p_limit_minutes, limit_minutes),
         applies_to = coalesce(p_applies_to, applies_to),
         required_items = coalesce(p_required_items, required_items),
         owner_roles = coalesce(p_owner_roles, owner_roles),
         updated_by = auth.uid(), updated_at = now()
   WHERE step = p_step;
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.trg_bodyshop_step_sync()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  c public.bodyshop_step_config;
  v_manual boolean := coalesce(current_setting('bodyshop.step_manual', true), '0') = '1';
  v_candidate integer;
  v_step integer;
  v_next integer;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;

  IF TG_OP = 'INSERT' THEN
    NEW.step := coalesce(NEW.step, public.bodyshop_step_for_stage(coalesce(NEW.operational_stage, NEW.current_stage), NEW.payment_type));
    NEW.step_started_at := coalesce(NEW.step_started_at, NEW.received_at, now());
    RETURN NEW;
  END IF;

  -- Moves through bodyshop_move_step() (or migration) are trusted.
  IF v_manual THEN
    IF NEW.step IS DISTINCT FROM OLD.step THEN
      NEW.step_started_at := now();
      NEW.step_status := NULL;
      NEW.step_due_at := NULL;
    END IF;
    RETURN NEW;
  END IF;

  -- Nobody writes step directly.
  NEW.step := OLD.step;
  IF coalesce(NEW.overall_status, 'active') <> 'active' THEN RETURN NEW; END IF;

  v_candidate := public.bodyshop_step_for_stage(coalesce(NEW.operational_stage, NEW.current_stage), NEW.payment_type);
  v_step := coalesce(OLD.step, 1);

  IF NOT c.gates_enforced THEN
    -- rollout mode: follow the old stage, but only when this save changed it, so a step
    -- set by hand in the tracker is not undone by an unrelated save
    IF coalesce(NEW.operational_stage, NEW.current_stage) IS DISTINCT FROM coalesce(OLD.operational_stage, OLD.current_stage) THEN
      v_step := v_candidate;
    END IF;
  ELSE
    -- automation may only move forward, one complete gate at a time, never back
    WHILE v_step < v_candidate LOOP
      EXIT WHEN jsonb_array_length(public.bodyshop_step_missing_for_card(NEW, v_step)) > 0;
      v_next := public.bodyshop_step_neighbour(v_step, NEW.payment_type, 1);
      EXIT WHEN v_next IS NULL OR v_next > v_candidate;
      v_step := v_next;
    END LOOP;
  END IF;

  -- Payment type changed so this step no longer applies → next step that does.
  IF NOT public.bodyshop_step_applies(v_step, NEW.payment_type) THEN
    v_step := coalesce(public.bodyshop_step_neighbour(v_step, NEW.payment_type, 1), v_step);
  END IF;

  IF v_step IS DISTINCT FROM OLD.step THEN
    NEW.step := v_step;
    NEW.step_started_at := now();
    NEW.step_status := NULL;
    NEW.step_due_at := NULL;
  END IF;
  RETURN NEW;
END $function$;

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
       AND (EXISTS (   -- DBL-0227: split the OR so each half uses an index (was a seq scan of every event per card)
              SELECT 1 FROM public.insurance_recon_events e
               WHERE e.event_type = 'insurance_do'
                 AND e.claim_norm = public.normalize_insurance_claim_no(p_card.claim_intimation_no))
            OR EXISTS (
              SELECT 1 FROM public.insurance_recon_claim_status s
                JOIN public.insurance_recon_events e ON e.match_key = s.match_key
               WHERE s.repair_card_id = p_card.id AND e.event_type = 'insurance_do')) THEN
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
    -- phase 7: the "car ready" customer WhatsApp went out (insurance: "DO received, collect your car", DBL-0263). Hand tick otherwise (e.g. sending switched off).
    IF EXISTS (SELECT 1 FROM public.bodyshop_alert_log a
                WHERE a.repair_card_id = p_card.id AND a.alert_type IN ('customer_ready', 'customer_do_received') AND a.status = 'sent'
                  AND coalesce(a.whatsapp_count, 0) > 0) THEN   -- an app notification alone is not a WhatsApp
      RETURN true;
    END IF;
    RETURN NULL;
  ELSE
    RETURN NULL;   -- before_photos, after_photos, delivery_photo
  END CASE;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_queue_customer_message(p_card_id integer, p_kind text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_on boolean;
  k public.bodyshop_repair_cards;
  n integer;
  v_progress text[] := ARRAY['estimate_started','insurer_informed','survey','invoice_started'];
  v_id bigint;
BEGIN
  IF p_kind NOT IN ('received','estimate','approved','work_started','ready',
                    'estimate_started','insurer_informed','survey','invoice_started','invoice_done','do_received','delivered') THEN
    RETURN false;
  END IF;
  SELECT coalesce((customer_messages->>p_kind)::boolean, true) INTO v_on FROM public.bodyshop_step_config WHERE id = 1;
  IF NOT coalesce(v_on, true) THEN RETURN false; END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_kind = 'delivered' THEN
    IF k.overall_status <> 'delivered' THEN RETURN false; END IF;
  ELSIF k.overall_status <> 'active' THEN
    RETURN false;
  END IF;

  -- Progress messages wait 10 minutes (the sender skips rows claimed in the last 10 minutes).
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, recipients, channel, payload, created_by, dedupe_key, claimed_at)
  VALUES (k.id, k.step, 'customer_' || p_kind, 'customer', 'whatsapp',
          coalesce(p_payload, '{}'::jsonb) || jsonb_build_object('reg_number', k.reg_number), auth.uid(), 'once',
          CASE WHEN p_kind = ANY (v_progress) THEN now() END)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN false; END IF;   -- already sent once: changes nothing

  -- A newer message makes a waiting progress message pointless. The skipped row gives up its
  -- once-only key, so the step can still be told if the car reaches it again.
  UPDATE public.bodyshop_alert_log
     SET status = 'skipped', error = coalesce(error || '; ', '') || 'superseded', dedupe_key = NULL
   WHERE repair_card_id = k.id AND recipients = 'customer' AND status = 'pending' AND id <> v_id
     AND alert_type = ANY (SELECT 'customer_' || x FROM unnest(v_progress) x);

  IF NOT (p_kind = ANY (v_progress)) THEN PERFORM public.bodyshop_invoke_notify(); END IF;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'bodyshop_queue_customer_message(%, %) failed: %', p_card_id, p_kind, SQLERRM;
  RETURN false;
END $function$;

CREATE OR REPLACE FUNCTION public.trg_bodyshop_customer_msg_card()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_ins boolean := coalesce(NEW.payment_type, 'insurance') = 'insurance';
  v_old smallint;
  s public.bodyshop_settlements;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.bodyshop_queue_customer_message(NEW.id, 'received');
    RETURN NULL;
  END IF;

  v_old := coalesce(OLD.step, 0);
  IF NEW.step IS NOT NULL AND NEW.step > v_old THEN          -- forward only; a move back sends nothing
    IF NEW.step = 2 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'estimate_started');
    ELSIF NEW.step = 3 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'insurer_informed');
    ELSIF NEW.step = 4 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'survey');
    END IF;

    IF v_ins AND v_old < 5 AND NEW.step >= 5 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'approved',
        jsonb_build_object('customer_share', NEW.customer_told_share_amount, 'approved_amount', NEW.insurance_approved_amount));
    END IF;

    IF NEW.step = 6 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'invoice_started');
    END IF;

    IF v_ins AND v_old < 7 AND NEW.step IN (7, 8) THEN
      SELECT * INTO s FROM public.bodyshop_settlements WHERE repair_card_id = NEW.id;
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'invoice_done',
        jsonb_build_object('invoice_amount', s.invoice_amount));
    END IF;

    IF NEW.step = 9 AND v_old < 9 THEN
      IF v_ins THEN
        SELECT * INTO s FROM public.bodyshop_settlements WHERE repair_card_id = NEW.id;
        PERFORM public.bodyshop_queue_customer_message(NEW.id, 'do_received',
          -- unknown share stays null: the message then says the advisor will tell the amount
          jsonb_build_object('customer_due', CASE WHEN s.customer_remaining_amount IS NULL THEN NULL
                                                  ELSE greatest(s.customer_remaining_amount, 0) END,
                             'do_amount', s.do_amount, 'invoice_amount', s.invoice_amount));
      ELSE
        PERFORM public.bodyshop_queue_customer_message(NEW.id, 'ready');
      END IF;
    END IF;
  END IF;

  IF NEW.payment_type = 'cash' AND coalesce(OLD.estimated_amount, 0) = 0 AND coalesce(NEW.estimated_amount, 0) > 0 THEN
    PERFORM public.bodyshop_queue_customer_message(NEW.id, 'estimate', jsonb_build_object('amount', NEW.estimated_amount));
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.bodyshop_update_step_config(p_patch jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_allowed text[] := ARRAY['open_minute','close_minute','work_days','working_hours_only','due_soon_pct','pause_on_hold',
    'gates_enforced','owner_check','advisor_move_back','promised_change_needs_reason','alerts_app','alerts_whatsapp',
    'alert_repeat_minutes','alert_recipients','min_receive_photos','customer_messages','do_email','morning_summary'];
  -- keys allowed inside the jsonb settings, with their type
  v_sub jsonb := '{
    "customer_messages": {"received":"boolean","estimate":"boolean","approved":"boolean","work_started":"boolean","promised_changed":"boolean","ready":"boolean",
                          "estimate_started":"boolean","insurer_informed":"boolean","survey":"boolean","invoice_started":"boolean",
                          "invoice_done":"boolean","do_received":"boolean","delivered":"boolean"},
    "do_email": {"mailbox":"string","attach_by_claim":"boolean","read_amount":"boolean","unmatched_to_problems":"boolean"},
    "morning_summary": {"enabled":"boolean","send_at":"string","send_to":"string"}
  }'::jsonb;
  k text;
  sk text;
  v_t text;
BEGIN
  IF NOT public.bodyshop_is_step_manager() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can change Settings.');
  END IF;
  FOR k IN SELECT jsonb_object_keys(coalesce(p_patch, '{}'::jsonb)) LOOP
    IF NOT k = ANY (v_allowed) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Unknown setting: ' || k);
    END IF;
    IF v_sub ? k THEN
      IF jsonb_typeof(p_patch->k) <> 'object' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Setting ' || k || ' must be an object.');
      END IF;
      FOR sk IN SELECT jsonb_object_keys(p_patch->k) LOOP
        v_t := v_sub->k->>sk;
        IF v_t IS NULL THEN
          RETURN jsonb_build_object('ok', false, 'error', 'Unknown setting: ' || k || '.' || sk);
        END IF;
        IF jsonb_typeof(p_patch->k->sk) NOT IN (v_t, 'null') OR (v_t = 'boolean' AND jsonb_typeof(p_patch->k->sk) = 'null') THEN
          RETURN jsonb_build_object('ok', false, 'error', 'Setting ' || k || '.' || sk || ' must be a ' || v_t || '.');
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  IF p_patch->'morning_summary'->>'send_at' IS NOT NULL AND p_patch->'morning_summary'->>'send_at' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Morning summary time must look like 09:00.');
  END IF;
  IF p_patch->'do_email'->>'mailbox' IS NOT NULL AND p_patch->'do_email'->>'mailbox' !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Mailbox must be an email address.');
  END IF;
  UPDATE public.bodyshop_step_config SET
    open_minute = coalesce((p_patch->>'open_minute')::integer, open_minute),
    close_minute = coalesce((p_patch->>'close_minute')::integer, close_minute),
    work_days = coalesce((SELECT array_agg(x::smallint) FROM jsonb_array_elements_text(p_patch->'work_days') x), work_days),
    working_hours_only = coalesce((p_patch->>'working_hours_only')::boolean, working_hours_only),
    due_soon_pct = coalesce((p_patch->>'due_soon_pct')::integer, due_soon_pct),
    pause_on_hold = coalesce((p_patch->>'pause_on_hold')::boolean, pause_on_hold),
    gates_enforced = coalesce((p_patch->>'gates_enforced')::boolean, gates_enforced),
    owner_check = coalesce((p_patch->>'owner_check')::boolean, owner_check),
    advisor_move_back = coalesce((p_patch->>'advisor_move_back')::boolean, advisor_move_back),
    promised_change_needs_reason = coalesce((p_patch->>'promised_change_needs_reason')::boolean, promised_change_needs_reason),
    alerts_app = coalesce((p_patch->>'alerts_app')::boolean, alerts_app),
    alerts_whatsapp = coalesce((p_patch->>'alerts_whatsapp')::boolean, alerts_whatsapp),
    alert_repeat_minutes = coalesce((p_patch->>'alert_repeat_minutes')::integer, alert_repeat_minutes),
    alert_recipients = coalesce(p_patch->>'alert_recipients', alert_recipients),
    min_receive_photos = coalesce((p_patch->>'min_receive_photos')::integer, min_receive_photos),
    customer_messages = customer_messages || coalesce(p_patch->'customer_messages', '{}'::jsonb),
    do_email = do_email || coalesce(p_patch->'do_email', '{}'::jsonb),
    morning_summary = morning_summary || coalesce(p_patch->'morning_summary', '{}'::jsonb),
    updated_by = auth.uid(), updated_at = now()
  WHERE id = 1;
  RETURN jsonb_build_object('ok', true);
END $function$;

REVOKE ALL ON FUNCTION public.bodyshop_queue_customer_message(integer, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER zz_bodyshop_step_sync
  BEFORE INSERT OR UPDATE OF current_stage, operational_stage, overall_status, payment_type, customer_type, step
  ON public.bodyshop_repair_cards
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_step_sync();

-- renumber: hand ticks and active cards (step 6 ↔ 7), history left as it is
UPDATE public.bodyshop_step_checklist_items
   SET step = CASE WHEN item_key IN ('reinspection_email', 'reinspection', 'parts_entry_done', 'final_labour_amount') THEN 7 ELSE 6 END
 WHERE step IN (6, 7);
-- the old customer push trigger stays off (DBL-0263): only the card's other triggers are paused here
DO $do$
DECLARE v_off text[]; v_t text;
BEGIN
  SELECT coalesce(array_agg(tgname::text), '{}') INTO v_off FROM pg_trigger
   WHERE tgrelid = 'public.bodyshop_repair_cards'::regclass AND NOT tgisinternal AND tgenabled = 'D';
  ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER USER;
  UPDATE public.bodyshop_repair_cards SET step = 13 - step WHERE step IN (6, 7);
  ALTER TABLE public.bodyshop_repair_cards ENABLE TRIGGER USER;
  FOREACH v_t IN ARRAY v_off LOOP
    EXECUTE format('ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER %I', v_t);
  END LOOP;
END
$do$;
SELECT public.bodyshop_refresh_step_status();
