-- =============================================================================
-- Bodyshop Repair Tracker redesign — Phase 7: automation (DBL-0208).
--
-- NOT APPLIED. For owner review; apply by hand after the phase 1–6 migrations.
-- Local test: supabase/tests/bodyshop_steps/README.md
--
-- What this does
--   * Sender for bodyshop_alert_log (the queue phase 1 created):
--       - team alerts (overdue, moved back, hold, extra damage, morning summary) → app push
--         through the existing customer_push_outbox / send-chat-push pipeline (staff tokens), and
--         WhatsApp through the existing Meta template sender pattern (wa_agent_config + wa_templates);
--       - customer WhatsApps: car received, estimate (cash), insurance approved, work started,
--         promised date changed, car ready.
--     Edge function `bodyshop-notify` does the sending (verify_jwt = false, takes no input; it only
--     sends rows already queued here, like driver-trip-notify).
--   * New switch wa_agent_config.bodyshop_notify_enabled (default OFF): no WhatsApp leaves until it is
--     switched on and the 8 new templates (status 'draft') are approved by Meta. App push follows the
--     existing Settings switch "app alerts" (bodyshop_step_config.alerts_app).
--   * Customer messages are queued by triggers, only on a real change after this migration
--     (new card, step 4 → 5, step → 9, first floor job started, cash estimate saved). Each one at most
--     once per card. Promised-date changes were already queued by phase 1.
--   * Overdue alerts: queued during shop hours for each overdue car, repeated every
--     alert_repeat_minutes (default 4 h) while it stays overdue. Cars on hold are skipped.
--   * Morning summary: queued once a day at morning_summary.send_at (IST), within 3 h.
--   * One cron job `bodyshop-automation-tick` every 10 minutes runs the above and pokes the sender.
--   * Document reading (OCR, OpenAI, key already in wa_agent_config): new table bodyshop_doc_reads.
--     A new approval copy upload queues a read; edge function `bodyshop-doc-read` reads amounts and
--     approved lines. Nothing on the card changes until a person presses "Use" (bodyshop_apply_doc_read).
--   * DO from the insurance mailbox: bodyshop_mailbox_do(card) shows the DO email the existing
--     Dot mailbox feed matched to the car; the car screen offers it to fill the DO box. The DO amount
--     is never written automatically (Accounts and Recovery read it).
--
-- Not touched: Accounts module, bodyshop_settlements, send-chat-push, existing WhatsApp functions.
-- Rollback: drop the cron job, the triggers and functions below, table bodyshop_doc_reads, the new
-- bodyshop_alert_log columns and wa_agent_config.bodyshop_notify_enabled. The queue rows stay (log).
-- =============================================================================

BEGIN;

-- ── 1. Switch and queue columns ──────────────────────────────────────────────
ALTER TABLE public.wa_agent_config
  ADD COLUMN IF NOT EXISTS bodyshop_notify_enabled boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.wa_agent_config.bodyshop_notify_enabled IS
  'Bodyshop Repair Tracker: when true, team alerts and customer updates are also sent on WhatsApp.';

ALTER TABLE public.bodyshop_alert_log
  ADD COLUMN IF NOT EXISTS attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS error text,
  ADD COLUMN IF NOT EXISTS message_id text,
  ADD COLUMN IF NOT EXISTS dedupe_key text,
  ADD COLUMN IF NOT EXISTS push_count integer,
  ADD COLUMN IF NOT EXISTS whatsapp_count integer;
COMMENT ON COLUMN public.bodyshop_alert_log.dedupe_key IS
  'Phase 7: same card + type + key is queued only once (e.g. one "car ready" message per card, one morning summary per day).';

CREATE UNIQUE INDEX IF NOT EXISTS bodyshop_alert_log_dedupe_uidx
  ON public.bodyshop_alert_log (coalesce(repair_card_id, 0), alert_type, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

-- ── 2. WhatsApp templates (Hinglish, UTILITY, 'draft' until submitted to Meta) ─
INSERT INTO public.wa_templates (name, display_name, category, language, status, header_type,
                                 body_text, footer_text, buttons, variable_examples, campaign_type)
VALUES
('bodyshop_car_received_v1', 'Bodyshop: car received', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} humare bodyshop mein receive ho gayi hai.
Job card: {{3}}

Aapke service advisor {{4}} hain, mobile {{5}}. Kaam ki har jaankari aapko yahin milegi.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234'),
   jsonb_build_object('name','3','example_value','JC-BS-2627-001234'),
   jsonb_build_object('name','4','example_value','Amit Verma'),
   jsonb_build_object('name','5','example_value','9876543210')),
 'bodyshop_repair'),
('bodyshop_estimate_ready_v1', 'Bodyshop: estimate ready (cash)', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} ki repair ka estimate tayyar hai: Rs {{3}}.

Kaam shuru karne ke liye apni manzoori dein. Sawaal ho to advisor {{4}} ({{5}}) se baat karein.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234'),
   jsonb_build_object('name','3','example_value','18,500'),
   jsonb_build_object('name','4','example_value','Amit Verma'),
   jsonb_build_object('name','5','example_value','9876543210')),
 'bodyshop_repair'),
('bodyshop_insurance_approved_v1', 'Bodyshop: insurance approved', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Insurance company ne aapki gaadi {{2}} ki repair approve kar di hai.
Aapka anumanit hissa: Rs {{3}}

Repair ka kaam ab shuru hoga.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234'),
   jsonb_build_object('name','3','example_value','4,200')),
 'bodyshop_repair'),
('bodyshop_work_started_v1', 'Bodyshop: repair started', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} ki repair ka kaam shuru ho gaya hai.
Delivery ki sambhavit tareekh: {{3}}$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234'),
   jsonb_build_object('name','3','example_value','18 Dec 2026')),
 'bodyshop_repair'),
('bodyshop_promised_changed_v1', 'Bodyshop: delivery date changed', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} ki delivery ki nayi tareekh {{3}} hai.
Kaaran: {{4}}

Asuvidha ke liye khed hai.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234'),
   jsonb_build_object('name','3','example_value','20 Dec 2026'),
   jsonb_build_object('name','4','example_value','Part aane mein der')),
 'bodyshop_repair'),
('bodyshop_car_ready_v1', 'Bodyshop: car ready', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} tayyar hai.

Payment aur delivery ke liye advisor {{3}} ({{4}}) se sampark karein. Kripya original RC saath layein.$b$,
 'Team Techwheels', NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Rahul Sharma'),
   jsonb_build_object('name','2','example_value','RJ14AB1234'),
   jsonb_build_object('name','3','example_value','Amit Verma'),
   jsonb_build_object('name','4','example_value','9876543210')),
 'bodyshop_repair'),
('bodyshop_team_alert_v1', 'Bodyshop: team alert', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaste {{1}},

Bodyshop alert: {{2}}
Gaadi: {{3}} (job card {{4}})
{{5}}

Repair Tracker mein dekhein.$b$,
 NULL, NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Amit'),
   jsonb_build_object('name','2','example_value','Overdue at step 4 Survey & approval'),
   jsonb_build_object('name','3','example_value','RJ14AB1234'),
   jsonb_build_object('name','4','example_value','JC-BS-2627-001234'),
   jsonb_build_object('name','5','example_value','Due 12 Dec 3:00 pm. Owner: Insurance coordinator')),
 'bodyshop_repair'),
('bodyshop_morning_summary_v1', 'Bodyshop: morning summary', 'UTILITY', 'en', 'draft', NULL,
 $b$Namaste {{1}},

Bodyshop, {{2}}
{{3}} cars in the workshop
Overdue {{4}} · due soon {{5}} · on hold {{6}}
Ready for delivery {{7}} · promised today {{8}}
{{9}} cars with data problems

Open the Repair Tracker for the list.$b$,
 NULL, NULL,
 jsonb_build_array(
   jsonb_build_object('name','1','example_value','Amit'),
   jsonb_build_object('name','2','example_value','13 Dec'),
   jsonb_build_object('name','3','example_value','42'),
   jsonb_build_object('name','4','example_value','5'),
   jsonb_build_object('name','5','example_value','7'),
   jsonb_build_object('name','6','example_value','3'),
   jsonb_build_object('name','7','example_value','4'),
   jsonb_build_object('name','8','example_value','6'),
   jsonb_build_object('name','9','example_value','2')),
 'bodyshop_repair')
ON CONFLICT (name) DO NOTHING;

-- ── 3. Poke the sender (async; never raises) ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_invoke_notify()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN RETURN; END IF;
  PERFORM net.http_post(
    url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/bodyshop-notify',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'bodyshop_invoke_notify failed: %', SQLERRM;   -- never blocks a card save
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_invoke_doc_read()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN RETURN; END IF;
  PERFORM net.http_post(
    url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/bodyshop-doc-read',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'bodyshop_invoke_doc_read failed: %', SQLERRM;
END $$;

-- ── 4. Customer messages ─────────────────────────────────────────────────────
-- kind: received | estimate | approved | work_started | ready   (promised_changed is queued by phase 1)
CREATE OR REPLACE FUNCTION public.bodyshop_queue_customer_message(p_card_id integer, p_kind text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_on boolean;
  k public.bodyshop_repair_cards;
  n integer;
BEGIN
  IF p_kind NOT IN ('received','estimate','approved','work_started','ready') THEN RETURN false; END IF;
  SELECT coalesce((customer_messages->>p_kind)::boolean, true) INTO v_on FROM public.bodyshop_step_config WHERE id = 1;
  IF NOT coalesce(v_on, true) THEN RETURN false; END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND OR k.overall_status <> 'active' THEN RETURN false; END IF;

  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, recipients, channel, payload, created_by, dedupe_key)
  VALUES (k.id, k.step, 'customer_' || p_kind, 'customer', 'whatsapp',
          coalesce(p_payload, '{}'::jsonb) || jsonb_build_object('reg_number', k.reg_number), auth.uid(), 'once')
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN PERFORM public.bodyshop_invoke_notify(); END IF;
  RETURN n > 0;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'bodyshop_queue_customer_message(%, %) failed: %', p_card_id, p_kind, SQLERRM;
  RETURN false;
END $$;

-- Card events: new card → received; step 4 → 5 → approved; into step 9 → ready; cash estimate first saved → estimate.
-- WHEN on the final row: the step is set by the BEFORE trigger from the old stage, not by the UPDATE itself.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_customer_msg_card()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.bodyshop_queue_customer_message(NEW.id, 'received');
    RETURN NULL;
  END IF;
  IF OLD.step = 4 AND NEW.step = 5 THEN
    PERFORM public.bodyshop_queue_customer_message(NEW.id, 'approved',
      jsonb_build_object('customer_share', NEW.customer_told_share_amount, 'approved_amount', NEW.insurance_approved_amount));
  END IF;
  IF NEW.step = 9 AND coalesce(OLD.step, 0) < 9 THEN
    PERFORM public.bodyshop_queue_customer_message(NEW.id, 'ready');
  END IF;
  IF NEW.payment_type = 'cash' AND coalesce(OLD.estimated_amount, 0) = 0 AND coalesce(NEW.estimated_amount, 0) > 0 THEN
    PERFORM public.bodyshop_queue_customer_message(NEW.id, 'estimate', jsonb_build_object('amount', NEW.estimated_amount));
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bodyshop_customer_msg_card_ins ON public.bodyshop_repair_cards;
CREATE TRIGGER trg_bodyshop_customer_msg_card_ins
  AFTER INSERT ON public.bodyshop_repair_cards
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_customer_msg_card();
DROP TRIGGER IF EXISTS trg_bodyshop_customer_msg_card_upd ON public.bodyshop_repair_cards;
CREATE TRIGGER trg_bodyshop_customer_msg_card_upd
  AFTER UPDATE ON public.bodyshop_repair_cards
  FOR EACH ROW
  WHEN (OLD.step IS DISTINCT FROM NEW.step OR OLD.estimated_amount IS DISTINCT FROM NEW.estimated_amount)
  EXECUTE FUNCTION public.trg_bodyshop_customer_msg_card();

-- First floor job started on a car (any role goes in progress / gets an in-time) → work_started.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_any_started(ba public.bodyshop_assignments)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.bodyshop_floor_slots(ba) s
                  WHERE s.in_ts IS NOT NULL OR s.work_status IN ('work_inprocess', 'completed')) $$;

CREATE OR REPLACE FUNCTION public.trg_bodyshop_customer_msg_floor()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_card integer;
BEGIN
  IF NOT coalesce(NEW.is_active, true) OR NOT public.bodyshop_floor_any_started(NEW) THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND public.bodyshop_floor_any_started(OLD) THEN RETURN NULL; END IF;   -- only the first start
  v_card := NEW.repair_card_id;
  IF v_card IS NULL AND btrim(coalesce(NEW.job_card_number, '')) <> '' THEN
    SELECT c.id INTO v_card FROM public.bodyshop_repair_cards c
     WHERE c.overall_status = 'active' AND upper(btrim(c.job_card_no)) = upper(btrim(NEW.job_card_number))
     ORDER BY c.id DESC LIMIT 1;
  END IF;
  IF v_card IS NOT NULL AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = v_card AND coalesce(c.step, 5) <= 5) THEN
    PERFORM public.bodyshop_queue_customer_message(v_card, 'work_started');
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bodyshop_customer_msg_floor ON public.bodyshop_assignments;
CREATE TRIGGER trg_bodyshop_customer_msg_floor
  AFTER INSERT OR UPDATE ON public.bodyshop_assignments
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_customer_msg_floor();

-- ── 5. Team alerts: overdue (repeat) and morning summary ─────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_in_shop_hours(p_at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE WHEN NOT c.working_hours_only THEN true ELSE
           extract(isodow FROM (p_at AT TIME ZONE c.timezone))::smallint = ANY (c.work_days)
           AND (extract(hour FROM (p_at AT TIME ZONE c.timezone)) * 60 + extract(minute FROM (p_at AT TIME ZONE c.timezone)))
               BETWEEN c.open_minute AND c.close_minute - 1
         END
    FROM public.bodyshop_step_config c WHERE c.id = 1 $$;

CREATE OR REPLACE FUNCTION public.bodyshop_queue_overdue_alerts(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  n integer;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  IF NOT FOUND OR NOT coalesce(public.bodyshop_in_shop_hours(p_now), false) THEN RETURN 0; END IF;
  PERFORM public.bodyshop_refresh_step_status();

  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, recipients, channel, payload)
  SELECT b.id, b.step, 'overdue', c.alert_recipients, 'app+whatsapp',
         jsonb_build_object('reg_number', b.reg_number, 'job_card_no', b.job_card_no, 'step_label', s.label,
                            'owner', s.owner_label, 'due_at', b.step_due_at,
                            'repeat', EXISTS (SELECT 1 FROM public.bodyshop_alert_log a
                                               WHERE a.repair_card_id = b.id AND a.alert_type = 'overdue' AND a.step = b.step))
    FROM public.bodyshop_repair_cards b
    LEFT JOIN public.bodyshop_step_settings s ON s.step = b.step
   WHERE b.overall_status = 'active' AND b.step_status = 'overdue'
     AND (b.hold_reason_code IS NULL OR NOT c.pause_on_hold)
     AND NOT EXISTS (SELECT 1 FROM public.bodyshop_alert_log a
                      WHERE a.repair_card_id = b.id AND a.alert_type = 'overdue' AND a.step = b.step
                        AND a.created_at > p_now - make_interval(mins => c.alert_repeat_minutes));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Numbers for the morning summary (same as the Settings preview, plus ready and promised today).
CREATE OR REPLACE FUNCTION public.bodyshop_morning_summary_counts(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  tz text := coalesce((SELECT timezone FROM public.bodyshop_step_config WHERE id = 1), 'Asia/Kolkata');
  v jsonb;
  v_problems integer;
BEGIN
  SELECT jsonb_build_object(
    'active', count(*),
    'overdue', count(*) FILTER (WHERE b.step_status = 'overdue' AND b.hold_reason_code IS NULL),
    'due_soon', count(*) FILTER (WHERE b.step_status = 'due_soon' AND b.hold_reason_code IS NULL),
    'on_hold', count(*) FILTER (WHERE b.hold_reason_code IS NOT NULL),
    'ready', count(*) FILTER (WHERE b.step = 9),
    'promised_today', count(*) FILTER (WHERE (b.promised_delivery_at AT TIME ZONE tz)::date = (p_now AT TIME ZONE tz)::date),
    'date', to_char(p_now AT TIME ZONE tz, 'FMDD Mon'))
    INTO v
    FROM public.bodyshop_repair_cards b WHERE b.overall_status = 'active';
  BEGIN
    SELECT count(DISTINCT p.repair_card_id) INTO v_problems FROM public.bodyshop_step_data_problems(NULL) p WHERE p.repair_card_id IS NOT NULL;
  EXCEPTION WHEN OTHERS THEN v_problems := NULL;
  END;
  RETURN v || jsonb_build_object('data_problems', v_problems);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_queue_morning_summary(p_now timestamptz DEFAULT now())
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  v_local timestamp;
  v_at time;
  n integer;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  IF NOT FOUND OR NOT coalesce((c.morning_summary->>'enabled')::boolean, true) THEN RETURN false; END IF;
  v_local := p_now AT TIME ZONE c.timezone;
  v_at := coalesce(nullif(c.morning_summary->>'send_at', ''), '09:00')::time;
  -- due from send_at for 3 hours (a missed tick still sends; never in the evening)
  IF v_local::time < v_at OR v_local::time >= v_at + interval '3 hours' THEN RETURN false; END IF;
  PERFORM public.bodyshop_refresh_step_status();
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, recipients, channel, payload, dedupe_key)
  VALUES (NULL, NULL, 'morning_summary', coalesce(nullif(c.morning_summary->>'send_to', ''), 'bodyshop_team'), 'app+whatsapp',
          public.bodyshop_morning_summary_counts(p_now), to_char(v_local, 'YYYY-MM-DD'))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;

-- ── 6. Sender support (service_role only) ────────────────────────────────────
-- Who gets a team alert. bodyshop_team: active users linked to a BODY SHOP employee, a surveyor or the
-- bodyshop manager; managers: BODYSHOP_MANAGER only. Phone: login phone, else employee mobile.
CREATE OR REPLACE FUNCTION public.bodyshop_alert_recipients(p_recipients text)
RETURNS TABLE (user_id uuid, name text, phone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT DISTINCT ON (u.id) u.id, coalesce(nullif(btrim(e.employee_name), ''), nullif(btrim(u.full_name), ''), 'Team'),
         coalesce(nullif(btrim(au.phone), ''), nullif(btrim(e.mobile_no), ''))
    FROM public.users u
    JOIN public.user_employee_links l ON l.user_id = u.id AND l.is_active
    JOIN public.employee_master e ON e.employee_code = l.employee_code AND coalesce(e.is_active, true)
    LEFT JOIN auth.users au ON au.id = u.id
   WHERE u.is_active
     AND CASE coalesce(p_recipients, 'bodyshop_team')
           WHEN 'managers' THEN upper(coalesce(e.role, '')) LIKE '%BODYSHOP_MANAGER%'
           ELSE upper(coalesce(e.department, '')) ~ 'BODY ?SHOP'
                OR upper(coalesce(e.role, '')) LIKE '%SURVEY%'
                OR upper(coalesce(e.role, '')) LIKE '%BODYSHOP_MANAGER%'
         END
   ORDER BY u.id $$;

-- App push for one alert to its recipients' staff app tokens. Uses the existing push outbox
-- (customer_push_outbox is the generic event outbox drained by send-chat-push; rows are per token).
CREATE OR REPLACE FUNCTION public.bodyshop_alert_push(p_alert_id bigint, p_title text, p_body text, p_data jsonb DEFAULT '{}'::jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  a public.bodyshop_alert_log;
  n integer;
BEGIN
  SELECT * INTO a FROM public.bodyshop_alert_log WHERE id = p_alert_id;
  IF NOT FOUND OR a.recipients = 'customer' THEN RETURN 0; END IF;
  INSERT INTO public.customer_push_outbox (event_key, token_id, title, body, data)
  SELECT 'bodyshop_alert:' || a.id, t.id, left(btrim(coalesce(p_title, 'Bodyshop')), 120), left(btrim(coalesce(p_body, '')), 240),
         coalesce(p_data, '{}'::jsonb) || jsonb_build_object('type', 'bodyshop_alert', 'alert_id', a.id::text,
                                                           'repair_card_id', coalesce(a.repair_card_id::text, ''))
    FROM public.device_push_tokens t
    JOIN public.bodyshop_alert_recipients(a.recipients) r ON r.user_id = t.user_id
   WHERE t.audience = 'staff' AND t.is_active
  ON CONFLICT (event_key, token_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.bodyshop_alert_log SET push_count = coalesce(push_count, 0) + n WHERE id = a.id;
  IF n > 0 THEN
    BEGIN PERFORM public.invoke_send_chat_push(); EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  RETURN n;
END $$;

-- Claim rows to send. A row stays 'pending' while it is being sent (claimed_at set), so the status
-- list is unchanged. Too old to be useful → skipped: customer 24 h, morning summary 3 h, other alerts 4 h.
CREATE OR REPLACE FUNCTION public.bodyshop_alert_claim(p_limit integer DEFAULT 20)
RETURNS SETOF public.bodyshop_alert_log
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  UPDATE public.bodyshop_alert_log
     SET status = 'skipped', error = coalesce(error || '; ', '') || 'stale'
   WHERE status = 'pending'
     AND created_at < now() - CASE WHEN recipients = 'customer' THEN interval '24 hours'
                                   WHEN alert_type = 'morning_summary' THEN interval '3 hours'
                                   ELSE interval '4 hours' END;
  UPDATE public.bodyshop_alert_log
     SET status = 'failed'
   WHERE status = 'pending' AND attempts >= 3 AND claimed_at < now() - interval '10 minutes';

  RETURN QUERY
  UPDATE public.bodyshop_alert_log a
     SET attempts = a.attempts + 1, claimed_at = now()
   WHERE a.id IN (
     SELECT q.id FROM public.bodyshop_alert_log q
      WHERE q.status = 'pending' AND q.attempts < 3
        AND (q.claimed_at IS NULL OR q.claimed_at < now() - interval '10 minutes')
      ORDER BY q.id
      LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
      FOR UPDATE SKIP LOCKED)
  RETURNING a.*;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_alert_finish(p_alert_id bigint, p_status text, p_error text DEFAULT NULL,
                                                        p_message_id text DEFAULT NULL, p_whatsapp_count integer DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF p_status NOT IN ('sent', 'skipped', 'failed', 'retry') THEN
    RAISE EXCEPTION 'Invalid status %', p_status USING ERRCODE = '22023';
  END IF;
  UPDATE public.bodyshop_alert_log
     SET status = CASE WHEN p_status = 'retry' THEN CASE WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END ELSE p_status END,
         -- retry: free the claim so the next run may try again after 5 minutes
         claimed_at = CASE WHEN p_status = 'retry' THEN now() - interval '5 minutes' ELSE claimed_at END,
         error = left(p_error, 500),
         message_id = coalesce(p_message_id, message_id),
         whatsapp_count = coalesce(p_whatsapp_count, whatsapp_count),
         sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE sent_at END
   WHERE id = p_alert_id;
END $$;

-- ── 7. Cron tick ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_automation_tick()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_overdue integer := 0;
  v_morning boolean := false;
  v_pending boolean;
BEGIN
  BEGIN v_overdue := public.bodyshop_queue_overdue_alerts(now());
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'overdue alerts: %', SQLERRM; END;
  BEGIN v_morning := public.bodyshop_queue_morning_summary(now());
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'morning summary: %', SQLERRM; END;
  SELECT EXISTS (SELECT 1 FROM public.bodyshop_alert_log WHERE status = 'pending' AND attempts < 3) INTO v_pending;
  IF v_pending THEN PERFORM public.bodyshop_invoke_notify(); END IF;
  IF EXISTS (SELECT 1 FROM public.bodyshop_doc_reads WHERE status = 'queued') THEN PERFORM public.bodyshop_invoke_doc_read(); END IF;
  RETURN jsonb_build_object('overdue_queued', v_overdue, 'morning_queued', v_morning, 'pending', v_pending);
END $$;

-- ── 8. Document reading (OCR) ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bodyshop_doc_reads (
  id bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  document_id bigint,                 -- bodyshop_repair_card_documents.id
  doc_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','reading','done','failed')),
  attempts smallint NOT NULL DEFAULT 0,
  claimed_at timestamptz,
  model text,
  result jsonb,                       -- approved_amount, claim_no, reg_number, insurer, lines[{description, kind, action, amount}], ...
  error text,
  requested_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  applied_at timestamptz,
  applied_by uuid,
  applied_fields text[]
);
CREATE INDEX IF NOT EXISTS bodyshop_doc_reads_card_idx ON public.bodyshop_doc_reads (repair_card_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bodyshop_doc_reads_queue_idx ON public.bodyshop_doc_reads (created_at) WHERE status IN ('queued','reading');
CREATE UNIQUE INDEX IF NOT EXISTS bodyshop_doc_reads_open_uidx ON public.bodyshop_doc_reads (repair_card_id, doc_key) WHERE status IN ('queued','reading');

ALTER TABLE public.bodyshop_doc_reads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bodyshop_doc_reads_select ON public.bodyshop_doc_reads;
CREATE POLICY bodyshop_doc_reads_select ON public.bodyshop_doc_reads FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
-- "Use" marks who used a reading (through bodyshop_apply_doc_read, as the signed-in user)
DROP POLICY IF EXISTS bodyshop_doc_reads_mark_applied ON public.bodyshop_doc_reads;
CREATE POLICY bodyshop_doc_reads_mark_applied ON public.bodyshop_doc_reads FOR UPDATE TO authenticated
  USING (public.has_module_modify('bodyshop_repair') AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id))
  WITH CHECK (applied_by = auth.uid());
GRANT SELECT ON public.bodyshop_doc_reads TO authenticated;
GRANT UPDATE (applied_at, applied_by, applied_fields) ON public.bodyshop_doc_reads TO authenticated;
DROP POLICY IF EXISTS bodyshop_doc_reads_request ON public.bodyshop_doc_reads;
CREATE POLICY bodyshop_doc_reads_request ON public.bodyshop_doc_reads FOR INSERT TO authenticated
  WITH CHECK (public.has_module_view('bodyshop_repair') AND requested_by = auth.uid() AND status = 'queued' AND attempts = 0
              AND result IS NULL AND applied_at IS NULL
              AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
GRANT INSERT (repair_card_id, document_id, doc_key, requested_by) ON public.bodyshop_doc_reads TO authenticated;
GRANT USAGE ON SEQUENCE public.bodyshop_doc_reads_id_seq TO authenticated;

-- Which uploaded documents are read: the insurer's approval copy.
CREATE OR REPLACE FUNCTION public.bodyshop_doc_read_kind(p_doc_key text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT p_doc_key IN ('doc_survey_approval') $$;

CREATE OR REPLACE FUNCTION public.bodyshop_queue_doc_read(p_card_id integer, p_doc_key text, p_document_id bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id bigint;
BEGIN
  IF NOT public.bodyshop_doc_read_kind(p_doc_key) THEN RETURN NULL; END IF;
  INSERT INTO public.bodyshop_doc_reads (repair_card_id, document_id, doc_key, requested_by)
  VALUES (p_card_id, p_document_id, p_doc_key, auth.uid())
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN PERFORM public.bodyshop_invoke_doc_read(); END IF;
  RETURN v_id;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'bodyshop_queue_doc_read failed: %', SQLERRM;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.trg_bodyshop_doc_read_on_upload()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.repair_card_id IS NOT NULL AND public.bodyshop_doc_read_kind(NEW.doc_key)
     AND (TG_OP = 'INSERT' OR NEW.storage_path IS DISTINCT FROM OLD.storage_path) THEN
    PERFORM public.bodyshop_queue_doc_read(NEW.repair_card_id::integer, NEW.doc_key, NEW.id);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bodyshop_doc_read_on_upload ON public.bodyshop_repair_card_documents;
CREATE TRIGGER trg_bodyshop_doc_read_on_upload
  AFTER INSERT OR UPDATE OF storage_path ON public.bodyshop_repair_card_documents
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_doc_read_on_upload();

-- "Read again" from the car screen (people who can see the card).
CREATE OR REPLACE FUNCTION public.bodyshop_request_doc_read(p_card_id integer, p_doc_key text DEFAULT 'doc_survey_approval')
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE v_doc bigint; v_id bigint;
BEGIN
  IF NOT public.has_module_view('bodyshop_repair') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have access to repair cards.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_repair_cards WHERE id = p_card_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.');
  END IF;
  IF NOT public.bodyshop_doc_read_kind(p_doc_key) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This document is not read automatically.');
  END IF;
  SELECT d.id INTO v_doc FROM public.bodyshop_repair_card_documents d
   WHERE d.repair_card_id = p_card_id AND d.doc_key = p_doc_key ORDER BY d.uploaded_at DESC NULLS LAST, d.id DESC LIMIT 1;
  IF v_doc IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Upload the approval copy first.'); END IF;
  -- insert as the signed-in user (policy: card visible to them)
  INSERT INTO public.bodyshop_doc_reads (repair_card_id, document_id, doc_key, requested_by)
  VALUES (p_card_id, v_doc, p_doc_key, auth.uid())
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN PERFORM public.bodyshop_invoke_doc_read(); END IF;
  RETURN jsonb_build_object('ok', true, 'queued', v_id IS NOT NULL);
END $$;

-- Use what was read: approved amount and/or the approved parts list. Runs as the signed-in user, so
-- the card's own RLS and edit rights apply. Never runs by itself.
CREATE OR REPLACE FUNCTION public.bodyshop_apply_doc_read(p_read_id bigint, p_fields text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  r public.bodyshop_doc_reads;
  v_amount numeric;
  v_parts text;
  n integer;
BEGIN
  IF NOT public.has_module_modify('bodyshop_repair') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.');
  END IF;
  SELECT * INTO r FROM public.bodyshop_doc_reads WHERE id = p_read_id;
  IF NOT FOUND OR r.status <> 'done' THEN RETURN jsonb_build_object('ok', false, 'error', 'Nothing read yet.'); END IF;
  IF p_fields IS NULL OR NOT (p_fields <@ ARRAY['approved_amount','approved_parts']) OR cardinality(p_fields) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose what to use.');
  END IF;

  v_amount := CASE WHEN r.result->>'approved_amount' ~ '^[0-9]+(\.[0-9]+)?$' THEN (r.result->>'approved_amount')::numeric END;
  SELECT string_agg(
           btrim(l->>'description')
           || CASE WHEN coalesce(l->>'action', '') <> '' THEN ' (' || (l->>'action') || ')' ELSE '' END
           || CASE WHEN l->>'amount' ~ '^[0-9]+(\.[0-9]+)?$' THEN ' ₹' || to_char((l->>'amount')::numeric, 'FM99,99,99,990') ELSE '' END,
           E'\n' ORDER BY ord)
    INTO v_parts
    FROM jsonb_array_elements(coalesce(r.result->'lines', '[]'::jsonb)) WITH ORDINALITY x(l, ord)
   WHERE coalesce(l->>'kind', 'part') = 'part' AND btrim(coalesce(l->>'description', '')) <> '';

  IF 'approved_amount' = ANY (p_fields) AND (v_amount IS NULL OR v_amount <= 0) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'No approved amount was read.');
  END IF;
  IF 'approved_parts' = ANY (p_fields) AND v_parts IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'No parts were read.');
  END IF;

  UPDATE public.bodyshop_repair_cards
     SET insurance_approved_amount = CASE WHEN 'approved_amount' = ANY (p_fields) THEN v_amount ELSE insurance_approved_amount END,
         approved_parts = CASE WHEN 'approved_parts' = ANY (p_fields) THEN v_parts ELSE approved_parts END
   WHERE id = r.repair_card_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'You cannot change this card.'); END IF;

  UPDATE public.bodyshop_doc_reads
     SET applied_at = now(), applied_by = auth.uid(),
         applied_fields = ARRAY(SELECT DISTINCT unnest(coalesce(applied_fields, '{}') || p_fields))
   WHERE id = r.id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- Edge function bodyshop-doc-read (service_role).
CREATE OR REPLACE FUNCTION public.bodyshop_doc_read_claim(p_limit integer DEFAULT 5)
RETURNS TABLE (id bigint, repair_card_id integer, doc_key text, storage_bucket text, storage_path text, content_type text, file_size_bytes bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  UPDATE public.bodyshop_doc_reads q SET status = 'failed', error = coalesce(q.error, 'gave up after 3 tries')
   WHERE q.status IN ('queued', 'reading') AND q.attempts >= 3 AND q.claimed_at < now() - interval '10 minutes';
  RETURN QUERY
  WITH c AS (
    UPDATE public.bodyshop_doc_reads r
       SET status = 'reading', attempts = r.attempts + 1, claimed_at = now()
     WHERE r.id IN (SELECT q.id FROM public.bodyshop_doc_reads q
                     WHERE q.attempts < 3
                       AND (q.status = 'queued' OR (q.status = 'reading' AND q.claimed_at < now() - interval '10 minutes'))
                     ORDER BY q.id LIMIT greatest(1, least(coalesce(p_limit, 5), 20)) FOR UPDATE SKIP LOCKED)
    RETURNING r.id, r.repair_card_id, r.doc_key, r.document_id)
  SELECT c.id, c.repair_card_id, c.doc_key, d.storage_bucket, d.storage_path, d.content_type, d.file_size_bytes
    FROM c
    LEFT JOIN LATERAL (
      SELECT x.* FROM public.bodyshop_repair_card_documents x
       WHERE (c.document_id IS NOT NULL AND x.id = c.document_id)
          OR (c.document_id IS NULL AND x.repair_card_id = c.repair_card_id AND x.doc_key = c.doc_key)
       ORDER BY (x.id = c.document_id) DESC, x.uploaded_at DESC NULLS LAST, x.id DESC LIMIT 1) d ON true;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_doc_read_finish(p_id bigint, p_status text, p_result jsonb DEFAULT NULL,
                                                           p_error text DEFAULT NULL, p_model text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF p_status NOT IN ('done', 'failed', 'retry') THEN RAISE EXCEPTION 'Invalid status %', p_status USING ERRCODE = '22023'; END IF;
  UPDATE public.bodyshop_doc_reads
     SET status = CASE p_status WHEN 'retry' THEN CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END ELSE p_status END,
         result = coalesce(p_result, result),
         error = left(p_error, 500),
         model = coalesce(p_model, model),
         read_at = CASE WHEN p_status = 'done' THEN now() ELSE read_at END
   WHERE id = p_id;
END $$;

-- ── 9. DO from the insurance mailbox (read-only) ─────────────────────────────
-- Latest DO email the existing mailbox feed (insurance_recon_events) holds for this car: matched by
-- the recon matcher or by claim no. Runs as the signed-in user (recon RLS: Accounts, Recovery, admin).
CREATE OR REPLACE FUNCTION public.bodyshop_mailbox_do(p_card_id integer)
RETURNS TABLE (event_id bigint, claim_no text, insurer text, do_amount numeric, email_date date, email_subject text, matched_by text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
  SELECT e.id, coalesce(e.claim_raw, e.claim_norm), e.insurer,
         coalesce(e.do_amount_inr, s.mail_do_inr), coalesce(e.email_date_ist, e.ingested_at::date), e.email_subject,
         CASE WHEN s.repair_card_id = c.id THEN 'matcher' ELSE 'claim_no' END
    FROM public.bodyshop_repair_cards c
    JOIN public.insurance_recon_events e ON e.event_type = 'insurance_do'
    LEFT JOIN public.insurance_recon_claim_status s ON s.match_key = e.match_key
   WHERE c.id = p_card_id
     AND (s.repair_card_id = c.id OR e.claim_norm = public.normalize_insurance_claim_no(c.claim_intimation_no))
   ORDER BY e.ingested_at DESC
   LIMIT 1 $$;

-- ── 10. Grants ───────────────────────────────────────────────────────────────
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'bodyshop_request_doc_read(integer, text)',
    'bodyshop_apply_doc_read(bigint, text[])',
    'bodyshop_mailbox_do(integer)',
    'bodyshop_in_shop_hours(timestamptz)',
    'bodyshop_invoke_doc_read()'     -- only pokes the reader, which reads queued rows only
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'bodyshop_invoke_notify()',
    'bodyshop_queue_customer_message(integer, text, jsonb)',
    'bodyshop_queue_overdue_alerts(timestamptz)',
    'bodyshop_morning_summary_counts(timestamptz)',
    'bodyshop_queue_morning_summary(timestamptz)',
    'bodyshop_alert_recipients(text)',
    'bodyshop_alert_push(bigint, text, text, jsonb)',
    'bodyshop_alert_claim(integer)',
    'bodyshop_alert_finish(bigint, text, text, text, integer)',
    'bodyshop_automation_tick()',
    'bodyshop_queue_doc_read(integer, text, bigint)',
    'bodyshop_doc_read_claim(integer)',
    'bodyshop_doc_read_finish(bigint, text, jsonb, text, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

-- ── 11. Cron: every 10 minutes ───────────────────────────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'bodyshop-automation-tick') THEN
      PERFORM cron.unschedule('bodyshop-automation-tick');
    END IF;
    PERFORM cron.schedule('bodyshop-automation-tick', '*/10 * * * *', 'SELECT public.bodyshop_automation_tick();');
  END IF;
END $$;

COMMIT;
