-- =============================================================================
-- DBL-0263 — Repair Tracker: the customer hears about every step, in the app and on WhatsApp.
--
-- Owner's request (22 Dec 2026): at every step the customer gets an app notification and a
-- WhatsApp message about where the car is, e.g. "invoice is done, now waiting for the DO",
-- "DO received, you can collect your car".
--
-- Messages (one per car per kind, forward moves only; a move back never sends anything):
--   new card ................................ received            (existing)
--   reaches step 2 Estimate .................. estimate_started    NEW
--   cash estimate saved ...................... estimate            (existing, with amount)
--   reaches step 3 Tell the insurance co. .... insurer_informed    NEW
--   reaches step 4 Survey & approval ......... survey              NEW
--   insurance car passes step 4 .............. approved            (existing; now also on a jump past 4)
--   first floor job started .................. work_started        (existing)
--   reaches step 6 Make the invoice .......... invoice_started     NEW  "repair done, invoice being made"
--   insurance car reaches step 7 or 8 ........ invoice_done        NEW  "invoice done (Rs X), waiting for the DO"
--   reaches step 9: insurance ................ do_received         NEW  "DO received, your share Rs X, collect your car"
--                   cash / FOC ............... ready               (existing)
--   delivered by staff (not the automatic
--   fully-paid close, not a migration close) . delivered           NEW  "delivered, thank you"
--
-- Short "progress" messages (estimate_started, insurer_informed, survey, invoice_started) wait
-- 10 minutes before sending, and are skipped if a newer message for the same car is queued in that
-- time: a car moved 1→2→3→4 in a few minutes gets one message, not three.
--
-- Channels (edge function bodyshop-notify, same queue bodyshop_alert_log):
--   * app push to the customer's phone (device_push_tokens, audience customer) — new, through
--     bodyshop_alert_customer_push; works now;
--   * WhatsApp template through the existing Meta number — when "Send bodyshop WhatsApps" is on and
--     the template is approved by Meta. The 7 new templates are added as drafts: send them to Meta
--     from Repair Tracker → Settings → WhatsApp sending.
-- Each message can be switched off in Settings (customer messages).
--
-- The old stage-based customer push (trigger bodyshop_repair_cards_customer_push_trg: "Invoice /
-- billing ready" at stage 15, "Ready for delivery" at stage 17) would now double up with
-- invoice_done / do_received / ready, so it is switched off (not removed).
--
-- Undo:
--   ALTER TABLE public.bodyshop_repair_cards ENABLE TRIGGER bodyshop_repair_cards_customer_push_trg;
--   ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER trg_bodyshop_customer_msg_delivered;
--   put back the DBL-0208 bodies of bodyshop_queue_customer_message / trg_bodyshop_customer_msg_card
--   and the DBL-0208 bodyshop_update_step_config; redeploy the previous bodyshop-notify.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

-- ── 1. WhatsApp templates (Hinglish, UTILITY, draft until sent to Meta) ────────
INSERT INTO public.wa_templates (name, display_name, category, language, status, header_type,
                                 body_text, footer_text, buttons, variable_examples, campaign_type)
VALUES
('bodyshop_estimate_started_v1', 'Bodyshop: estimate being made', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} ki jaanch ho gayi hai. Repair ka estimate banaya ja raha hai.

Sawaal ho to advisor {{3}} ({{4}}) se baat karein.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234'),
   jsonb_build_object('name','3','example_value','Amit Verma'),
   jsonb_build_object('name','4','example_value','9876543210')),
 'bodyshop_repair'),
('bodyshop_insurer_informed_v1', 'Bodyshop: insurance company informed', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} ke claim ki soochna insurance company ko de di gayi hai.
Ab surveyor ke survey ka intezaar hai. Aage ki jaankari hum aapko dete rahenge.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234')),
 'bodyshop_repair'),
('bodyshop_survey_v1', 'Bodyshop: survey and approval', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} ka survey aur insurance approval ka kaam chal raha hai.
Approval milte hi repair ka kaam shuru hoga.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234')),
 'bodyshop_repair'),
('bodyshop_repair_done_v1', 'Bodyshop: repair done, invoice being made', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} ki repair ka kaam pura ho gaya hai. Ab invoice banaya ja raha hai.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234')),
 'bodyshop_repair'),
('bodyshop_invoice_done_v1', 'Bodyshop: invoice done, waiting for DO', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} ka invoice ban gaya hai. Invoice amount: {{3}}

Ab insurance company se DO (delivery order) ka intezaar hai. DO aate hi hum aapko bata denge.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234'),
   jsonb_build_object('name','3','example_value','Rs 45,600')),
 'bodyshop_repair'),
('bodyshop_do_received_v1', 'Bodyshop: DO received, collect your car', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Insurance company se aapki gaadi {{2}} ka DO (delivery order) aa gaya hai.
{{3}}

Aap apni gaadi le ja sakte hain. Advisor {{4}} ({{5}}) se sampark karein. Kripya original RC saath layein.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234'),
   jsonb_build_object('name','3','example_value','Aapka hissa: Rs 5,742'),
   jsonb_build_object('name','4','example_value','Amit Verma'),
   jsonb_build_object('name','5','example_value','9876543210')),
 'bodyshop_repair'),
('bodyshop_car_delivered_v1', 'Bodyshop: car delivered', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} deliver ho gayi hai. Techwheels chunne ke liye dhanyavaad.

Koi bhi sawaal ho to isi number par reply karein.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234')),
 'bodyshop_repair')
ON CONFLICT (name) DO NOTHING;

-- ── 2. Queue a customer message ──────────────────────────────────────────────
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

REVOKE ALL ON FUNCTION public.bodyshop_queue_customer_message(integer, text, jsonb) FROM PUBLIC, anon, authenticated;

-- ── 3. Which message a step change sends ─────────────────────────────────────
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

-- Delivered by staff → thank-you. Not for the automatic fully-paid close (DBL-0257/0259) or a
-- migration close: those cars may have left earlier, or be collected later.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_customer_msg_delivered()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.bodyshop_queue_customer_message(NEW.id, 'delivered');
  RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.trg_bodyshop_customer_msg_delivered() FROM PUBLIC, anon, authenticated;

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bodyshop_customer_msg_delivered'
                   AND tgrelid = 'public.bodyshop_repair_cards'::regclass) THEN
    CREATE TRIGGER trg_bodyshop_customer_msg_delivered
      AFTER UPDATE ON public.bodyshop_repair_cards
      FOR EACH ROW
      WHEN (OLD.overall_status IS DISTINCT FROM NEW.overall_status AND NEW.overall_status = 'delivered'
            AND NEW.auto_delivered_paid_at IS NULL AND NEW.closed_by_migration_at IS NULL)
      EXECUTE FUNCTION public.trg_bodyshop_customer_msg_delivered();
  END IF;
  -- replaced by the step messages above (would send "Invoice / billing ready" / "Ready for delivery" twice)
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'bodyshop_repair_cards_customer_push_trg'
               AND tgrelid = 'public.bodyshop_repair_cards'::regclass AND tgenabled <> 'D') THEN
    EXECUTE 'ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER bodyshop_repair_cards_customer_push_trg';
  END IF;
END
$do$;

-- ── 4. App push for a queued customer message (called by bodyshop-notify) ────
CREATE OR REPLACE FUNCTION public.bodyshop_alert_customer_push(p_alert_id bigint, p_title text, p_body text, p_data jsonb DEFAULT '{}'::jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  a public.bodyshop_alert_log;
  k public.bodyshop_repair_cards;
  v_phone text;
  n integer;
BEGIN
  SELECT * INTO a FROM public.bodyshop_alert_log WHERE id = p_alert_id;
  IF NOT FOUND OR a.recipients <> 'customer' OR a.repair_card_id IS NULL THEN RETURN 0; END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = a.repair_card_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  v_phone := public.customer_push_resolve_phone_10(k.reg_number, k.customer_phone);
  IF v_phone IS NULL OR v_phone !~ '^[0-9]{10}$' THEN RETURN 0; END IF;

  INSERT INTO public.customer_push_outbox (event_key, token_id, title, body, data)
  SELECT 'bodyshop_customer:' || a.id, t.id, left(btrim(coalesce(p_title, 'Techwheels')), 120), left(btrim(coalesce(p_body, '')), 240),
         coalesce(p_data, '{}'::jsonb) || jsonb_build_object('audience', 'customer', 'reg_number', k.reg_number,
                                                             'type', 'bodyshop_step', 'alert_id', a.id::text)
    FROM public.device_push_tokens t
   WHERE t.audience = 'customer' AND t.is_active AND t.phone_10 = v_phone
  ON CONFLICT (event_key, token_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN
    UPDATE public.bodyshop_alert_log SET push_count = coalesce(push_count, 0) + n WHERE id = a.id;
    BEGIN PERFORM public.invoke_send_chat_push(); EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  RETURN n;
END $function$;

REVOKE ALL ON FUNCTION public.bodyshop_alert_customer_push(bigint, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_alert_customer_push(bigint, text, text, jsonb) TO service_role;

-- ── 5. Settings: switches for the new messages ───────────────────────────────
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

-- ── 6. Step 9 "Car ready WA sent" also ticks for the insurance "DO received" message ──
-- Same as DBL-0227 (20261224160000_bodyshop_step_board_speed2_DBL_0227.sql) apart from that one line.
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

