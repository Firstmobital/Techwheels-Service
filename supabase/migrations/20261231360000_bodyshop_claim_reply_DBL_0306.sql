-- DBL-0306: Repair Tracker. Fixed intimator per branch, and the insurer's reply to the claim intimation mail.
--   1. bodyshop_workshop_settings.intimator_name / intimator_mobile: default intimator of the branch. The values are data,
--      set on the database or in Settings, never in this file (public repository).
--   2. bodyshop_claim_replies: every answer to a sent claim intimation, what was read in it, what was written on the car and
--      what was not (with the reason). The mailbox itself is copied to gmail_messages every 5 minutes by another job.
--   3. A 5 minute job finds new answers and pokes the edge function bodyshop-claim-reply, which reads claim no. and surveyor.
--      Only empty boxes on the car are filled. A claim no. without any digit ("BY MAIL") counts as empty.
-- New columns / table / functions / cron job. No existing row is changed. Re-runnable.
-- Rollback: supabase/sql_checks/rollback/bodyshop_claim_reply_rollback_DBL_0306.sql

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.bodyshop_workshop_settings ADD COLUMN IF NOT EXISTS intimator_name text;
ALTER TABLE public.bodyshop_workshop_settings ADD COLUMN IF NOT EXISTS intimator_mobile text;
COMMENT ON COLUMN public.bodyshop_workshop_settings.intimator_name IS 'Default intimator of claim intimation mails; empty = the person who is logged in. DBL-0306.';

CREATE OR REPLACE FUNCTION public.bodyshop_save_workshop_settings(p_branch text, p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_branch text := btrim(coalesce(p_branch, ''));
  v_cc text[] := public.bodyshop_mail_list(p->>'intimation_cc');
  v_mail text[] := public.bodyshop_mail_list(p->>'email');
BEGIN
  IF NOT coalesce(public.bodyshop_is_step_manager(), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can change Settings.');
  END IF;
  IF v_branch = '' THEN RETURN jsonb_build_object('ok', false, 'error', 'Enter the branch.'); END IF;
  IF v_cc IS NULL OR v_mail IS NULL OR cardinality(v_mail) > 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Check the email addresses.');
  END IF;
  IF btrim(coalesce(p->>'pincode', '')) !~ '^(\d{6})?$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The pincode has 6 digits.');
  END IF;
  INSERT INTO public.bodyshop_workshop_settings AS w (branch, workshop_name, address, city, state, pincode, landmark,
      contact_name, contact_mobile, alternate_mobile, email, intimation_cc,
      intimator_name, intimator_mobile, updated_by)
  VALUES (v_branch, nullif(btrim(p->>'workshop_name'), ''), nullif(btrim(p->>'address'), ''), nullif(btrim(p->>'city'), ''),
      nullif(btrim(p->>'state'), ''), nullif(btrim(p->>'pincode'), ''), nullif(btrim(p->>'landmark'), ''),
      nullif(btrim(p->>'contact_name'), ''), nullif(btrim(p->>'contact_mobile'), ''), nullif(btrim(p->>'alternate_mobile'), ''),
      v_mail[1], v_cc, nullif(btrim(p->>'intimator_name'), ''), nullif(btrim(p->>'intimator_mobile'), ''), auth.uid())
  ON CONFLICT (branch) DO UPDATE SET workshop_name = excluded.workshop_name, address = excluded.address, city = excluded.city,
      state = excluded.state, pincode = excluded.pincode, landmark = excluded.landmark, contact_name = excluded.contact_name,
      contact_mobile = excluded.contact_mobile, alternate_mobile = excluded.alternate_mobile, email = excluded.email,
      intimation_cc = excluded.intimation_cc,
      -- a page opened before this update does not send these two
      intimator_name = CASE WHEN p ? 'intimator_name' THEN excluded.intimator_name ELSE w.intimator_name END,
      intimator_mobile = CASE WHEN p ? 'intimator_mobile' THEN excluded.intimator_mobile ELSE w.intimator_mobile END,
      updated_by = excluded.updated_by, updated_at = now();
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (auth.uid(), 'bodyshop_workshop_settings_saved', 'bodyshop_workshop_settings', v_branch, p);
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_facts(p_card_id integer, p_user uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  q public.bodyshop_claim_intimations;
  w public.bodyshop_workshop_settings;
  i record;
  v_model text;
  v_idv numeric;
  v_reg text;
  v_name text;
  v_phone text;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO q FROM public.bodyshop_claim_intimations WHERE repair_card_id = p_card_id;
  SELECT * INTO w FROM public.bodyshop_workshop_settings x WHERE lower(btrim(x.branch)) = lower(btrim(coalesce(k.branch, ''))) LIMIT 1;
  SELECT s.id, s.display_name, s.intimation_email, s.claim_email INTO i FROM public.settings_insurance_companies s
   WHERE s.id = public.resolve_settings_insurance_company_id(k.insurance_company);
  SELECT nullif(btrim(r.model), '') INTO v_model FROM public.service_reception_entries r WHERE r.id = k.reception_entry_id;
  v_reg := upper(regexp_replace(coalesce(k.reg_number, ''), '\s', '', 'g'));
  IF v_reg <> '' THEN
    SELECT a.idv, coalesce(v_model, nullif(btrim(a.model), '')) INTO v_idv, v_model FROM public.all_service_data a
     WHERE upper(btrim(a.vehicle_registration_number)) = v_reg ORDER BY a.idv IS NULL, a.id DESC LIMIT 1;
    IF NOT FOUND THEN
      SELECT nullif(btrim(r.model), '') INTO v_model FROM public.service_reception_entries r WHERE r.id = k.reception_entry_id;
    END IF;
  END IF;
  SELECT nullif(btrim(u.full_name), '') INTO v_name FROM public.users u WHERE u.id = p_user;
  SELECT nullif(btrim(e.mobile_no), '') INTO v_phone FROM public.user_employee_links l
    JOIN public.employee_master e ON upper(btrim(e.employee_code)) = upper(btrim(l.employee_code))
   WHERE l.user_id = p_user AND coalesce(l.is_active, true) AND btrim(coalesce(e.mobile_no, '')) <> '' LIMIT 1;

  RETURN jsonb_build_object(
    'card', jsonb_build_object('id', k.id, 'reg_number', k.reg_number, 'job_card_no', k.job_card_no, 'customer_name', k.customer_name,
      'customer_phone', k.customer_phone, 'insurance_type', k.insurance_type, 'insurance_company', k.insurance_company,
      'policy_no', k.insurance_policy_no, 'policy_valid_till', k.insurance_valid_date, 'estimate_amount', k.estimated_amount,
      'claim_intimation_no', k.claim_intimation_no, 'claim_intimated_at', k.claim_intimated_at,
      'active', k.overall_status = 'active',
      'insurance', coalesce(k.payment_type, 'insurance') = 'insurance' AND lower(btrim(coalesce(k.customer_type, ''))) NOT IN ('cash', 'foc'),
      'branch', k.branch),
    'suggest', jsonb_build_object('make_model', v_model, 'idv', CASE WHEN v_idv > 0 THEN v_idv END,
      -- the branch's fixed intimator (Settings); without one, the person who is logged in
      'intimator_name', CASE WHEN w.intimator_name IS NOT NULL THEN w.intimator_name ELSE v_name END,
      'intimator_mobile', CASE WHEN w.intimator_name IS NOT NULL THEN w.intimator_mobile ELSE v_phone END),
    'insurer', CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object('id', i.id, 'name', i.display_name,
      'email', nullif(btrim(i.intimation_email), ''), 'claim_email', nullif(btrim(i.claim_email), '')) END,
    'workshop', CASE WHEN w.branch IS NULL THEN NULL ELSE to_jsonb(w) - 'updated_by' - 'updated_at' END,
    'documents', coalesce((SELECT jsonb_object_agg(d.doc_key, to_jsonb(d) - 'doc_key') FROM (
        SELECT DISTINCT ON (x.doc_key) x.doc_key, x.id, x.file_name, x.content_type, x.file_size_bytes AS bytes,
               x.storage_bucket, x.storage_path, x.drive_file_id, x.drive_url
          FROM public.bodyshop_repair_card_documents x
         WHERE x.repair_card_id = p_card_id AND x.doc_key IN ('doc_claim_form', 'doc_estimate', 'doc_dl', 'doc_dl_back')
         ORDER BY x.doc_key, x.uploaded_at DESC NULLS LAST, x.id DESC) d), '{}'::jsonb),
    'saved', CASE WHEN q.repair_card_id IS NULL THEN NULL ELSE jsonb_build_object('details', q.details, 'cc', to_jsonb(q.cc),
      'reading', q.reading, 'error', q.error, 'sent_at', q.sent_at, 'sent_count', q.sent_count, 'version', q.version,
      -- a mail that never reported back may or may not have gone out
      'status', CASE WHEN q.status = 'sending' AND q.state_at < now() - interval '10 minutes' THEN 'unsure' ELSE q.status END) END);
END $$;

-- ── Answers of the insurer ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bodyshop_claim_replies (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gmail_id bigint NOT NULL UNIQUE,                    -- gmail_messages.id (no foreign key: that table belongs to another job)
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  from_address text, subject text, received_at timestamptz,
  trusted boolean NOT NULL,                           -- same mail conversation, or sent from the insurer's own mail domain
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  taken_at timestamptz,
  filled jsonb NOT NULL DEFAULT '[]'::jsonb,          -- [{field, value, old}] written on the car
  not_filled jsonb NOT NULL DEFAULT '[]'::jsonb,      -- [{field, value, why}] why: other | check | sender | closed
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bodyshop_claim_replies_card_idx ON public.bodyshop_claim_replies (repair_card_id, received_at);
COMMENT ON TABLE public.bodyshop_claim_replies IS 'Answers to claim intimation mails and what was taken from them for the car. DBL-0306.';
ALTER TABLE public.bodyshop_claim_replies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bodyshop_claim_replies_select ON public.bodyshop_claim_replies;
CREATE POLICY bodyshop_claim_replies_select ON public.bodyshop_claim_replies FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
REVOKE ALL ON public.bodyshop_claim_replies FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bodyshop_claim_replies TO authenticated;
GRANT ALL ON public.bodyshop_claim_replies TO service_role;

-- New mails that answer a sent claim intimation: in the same conversation, or with the car's number in the subject.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_reply_new()
RETURNS TABLE (gmail_id bigint, repair_card_id integer, trusted boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH sent AS (
    SELECT q.repair_card_id AS card, q.sent_at, own.gmail_thread_id AS thread, own.mailbox,
           upper(regexp_replace(coalesce(k.reg_number, ''), '[^A-Za-z0-9]', '', 'g')) AS reg,
           ARRAY(SELECT split_part(x, '@', 2) FROM unnest(public.bodyshop_mail_list(i.intimation_email)) x
                  WHERE split_part(x, '@', 2) !~ '^(gmail|googlemail|yahoo|ymail|rediffmail|hotmail|outlook|live|icloud)\.') AS domains
      FROM public.bodyshop_claim_intimations q
      JOIN public.bodyshop_repair_cards k ON k.id = q.repair_card_id
      LEFT JOIN public.gmail_messages own ON own.rfc_message_id = q.message_id
      LEFT JOIN public.settings_insurance_companies i ON i.id = public.resolve_settings_insurance_company_id(k.insurance_company)
     WHERE q.sent_at > now() - interval '90 days'
  )
  SELECT DISTINCT ON (m.id) m.id, s.card,
         coalesce(m.gmail_thread_id = s.thread, false) OR coalesce(lower(split_part(m.from_address, '@', 2)) = ANY (s.domains), false)
    FROM sent s JOIN public.gmail_messages m ON m.received_at > s.sent_at
     AND (m.gmail_thread_id = s.thread
          OR (length(s.reg) >= 8 AND position(s.reg IN upper(regexp_replace(coalesce(m.subject, ''), '[^A-Za-z0-9]', '', 'g'))) > 0))
   WHERE m.received_at > now() - interval '90 days' AND m.status = 'stored' AND NOT coalesce(m.is_sent, false)
     AND lower(coalesce(m.from_address, '')) <> lower(m.mailbox)
     AND NOT coalesce(m.labels, '{}') && ARRAY['SPAM', 'TRASH']
     AND NOT EXISTS (SELECT 1 FROM public.bodyshop_claim_replies r WHERE r.gmail_id = m.id)
   ORDER BY m.id, coalesce(m.gmail_thread_id = s.thread, false) DESC, s.sent_at DESC
$$;

-- One mail with what the reader needs. Service role only.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_reply_job(p_gmail_id bigint, p_card_id integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('from_address', m.from_address, 'from_name', m.from_name, 'subject', m.subject,
      'text', left(m.body_text, 40000), 'html', CASE WHEN btrim(coalesce(m.body_text, '')) = '' THEN left(m.body_html, 200000) END,
      'reg_number', k.reg_number, 'policy_no', k.insurance_policy_no, 'job_card_no', k.job_card_no,
      -- names, numbers and addresses that are ours, the customer's or the insurer's: never the surveyor
      'names', jsonb_build_array(k.customer_name, w.contact_name, w.intimator_name, q.details->>'intimator_name', q.details->>'driver_name'),
      'phones', jsonb_build_array(k.customer_phone, w.contact_mobile, w.alternate_mobile, w.intimator_mobile,
                                  q.details->>'intimator_mobile', q.details->>'insured_mobile'),
      'emails', to_jsonb(coalesce(w.intimation_cc, '{}') || coalesce(q.cc, '{}') || coalesce(public.bodyshop_mail_list(i.intimation_email), '{}')
                         || ARRAY[lower(m.mailbox), lower(w.email), lower(q.details->>'insured_email')]),
      'files', coalesce((SELECT jsonb_agg(jsonb_build_object('name', a.file_name, 'type', a.content_type, 'bytes', a.size_bytes,
                                 'bucket', a.storage_bucket, 'path', a.storage_path) ORDER BY a.position)
                           FROM public.gmail_attachments a WHERE a.message_id = m.id AND a.storage_path IS NOT NULL), '[]'::jsonb))
    FROM public.gmail_messages m JOIN public.bodyshop_repair_cards k ON k.id = p_card_id
    LEFT JOIN public.bodyshop_claim_intimations q ON q.repair_card_id = k.id
    LEFT JOIN public.bodyshop_workshop_settings w ON lower(btrim(w.branch)) = lower(btrim(coalesce(k.branch, '')))
    LEFT JOIN public.settings_insurance_companies i ON i.id = public.resolve_settings_insurance_company_id(k.insurance_company)
   WHERE m.id = p_gmail_id
$$;

-- Takes up to 5 mails to read. Three tries each, 10 minutes apart. Service role only.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_reply_take()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb;
BEGIN
  INSERT INTO public.bodyshop_claim_replies (gmail_id, repair_card_id, from_address, subject, received_at, trusted)
  SELECT n.gmail_id, n.repair_card_id, m.from_address, left(m.subject, 500), m.received_at, coalesce(n.trusted, false)
    FROM public.bodyshop_claim_reply_new() n JOIN public.gmail_messages m ON m.id = n.gmail_id
  ON CONFLICT (gmail_id) DO NOTHING;
  -- a try that never reported back
  UPDATE public.bodyshop_claim_replies SET status = 'failed', error = coalesce(error, 'The mail could not be read.')
   WHERE status = 'waiting' AND attempts >= 3 AND taken_at < now() - interval '10 minutes';
  WITH t AS (
    UPDATE public.bodyshop_claim_replies r SET attempts = attempts + 1, taken_at = now()
     WHERE r.id IN (SELECT x.id FROM public.bodyshop_claim_replies x
                     WHERE x.status = 'waiting' AND x.attempts < 3 AND (x.taken_at IS NULL OR x.taken_at < now() - interval '10 minutes')
                     ORDER BY x.received_at LIMIT 5 FOR UPDATE SKIP LOCKED)
    RETURNING r.id, r.gmail_id, r.repair_card_id, r.received_at)
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id) || public.bodyshop_claim_reply_job(t.gmail_id, t.repair_card_id) ORDER BY t.received_at), '[]'::jsonb)
    INTO v FROM t;
  RETURN v;
END $$;

-- What was read: p_found = {claim_no|surveyor_name|surveyor_contact|surveyor_email: {"value": text, "sure": bool}}.
-- sure = the value stands literally in the text of the mail. Fills only what is empty on the car. Service role only.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_reply_finish(p_id bigint, p_found jsonb, p_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r public.bodyshop_claim_replies;
  k public.bodyshop_repair_cards;
  f text;
  v text;
  v_col text;
  v_old text;
  v_why text;
  v_same boolean;       -- the mail is about the surveyor who is on the car already (or none is)
  v_none boolean;
  v_blank boolean;
  v_set jsonb := '{}'::jsonb;
  v_filled jsonb := '[]'::jsonb;
  v_not jsonb := '[]'::jsonb;
  c_num CONSTANT text := '\D';
BEGIN
  SELECT * INTO r FROM public.bodyshop_claim_replies WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'waiting' THEN RETURN; END IF;
  IF p_error IS NOT NULL THEN
    UPDATE public.bodyshop_claim_replies SET error = left(p_error, 500), status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'waiting' END WHERE id = p_id;
    RETURN;
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = r.repair_card_id FOR UPDATE;

  v_none := btrim(coalesce(k.surveyor_name, '') || coalesce(k.surveyor_contact, '')) = '';
  v_same := v_none
    OR (length(regexp_replace(coalesce(p_found->'surveyor_contact'->>'value', ''), c_num, '', 'g')) >= 10
        AND right(regexp_replace(p_found->'surveyor_contact'->>'value', c_num, '', 'g'), 10) = right(regexp_replace(coalesce(k.surveyor_contact, ''), c_num, '', 'g'), 10))
    OR (cardinality(public.bodyshop_surveyor_name_parts(k.surveyor_name)) > 0
        AND public.bodyshop_surveyor_name_parts(k.surveyor_name) = public.bodyshop_surveyor_name_parts(p_found->'surveyor_name'->>'value'));

  FOREACH f IN ARRAY ARRAY['claim_no', 'surveyor_name', 'surveyor_contact', 'surveyor_email'] LOOP
    v := nullif(btrim(p_found->f->>'value'), '');
    CONTINUE WHEN v IS NULL;
    v_col := CASE f WHEN 'claim_no' THEN 'claim_intimation_no' ELSE f END;
    v_old := nullif(btrim(coalesce(to_jsonb(k)->>v_col, '')), '');
    CONTINUE WHEN CASE f
      WHEN 'surveyor_contact' THEN right(regexp_replace(v, c_num, '', 'g'), 10) = right(regexp_replace(coalesce(v_old, ''), c_num, '', 'g'), 10)
      WHEN 'surveyor_name' THEN v_old IS NOT NULL AND v_same
      ELSE upper(regexp_replace(v, '\s', '', 'g')) = upper(regexp_replace(coalesce(v_old, ''), '\s', '', 'g')) END;
    v_blank := CASE f WHEN 'claim_no' THEN coalesce(v_old, '') !~ '\d' ELSE v_old IS NULL AND v_same END;
    v_why := CASE WHEN NOT v_blank THEN 'other'
                  WHEN k.overall_status IS DISTINCT FROM 'active' THEN 'closed'
                  WHEN NOT r.trusted THEN 'sender'
                  WHEN (p_found->f->>'sure')::boolean IS NOT TRUE THEN 'check' END;
    IF v_why IS NULL THEN
      v_set := v_set || jsonb_build_object(v_col, v);
      v_filled := v_filled || jsonb_build_object('field', f, 'value', v, 'old', v_old);
    ELSE
      v_not := v_not || jsonb_build_object('field', f, 'value', v, 'why', v_why);
    END IF;
  END LOOP;

  IF v_set <> '{}'::jsonb THEN
    UPDATE public.bodyshop_repair_cards SET
        claim_intimation_no = coalesce(v_set->>'claim_intimation_no', claim_intimation_no),
        surveyor_name = coalesce(v_set->>'surveyor_name', surveyor_name),
        surveyor_contact = coalesce(v_set->>'surveyor_contact', surveyor_contact),
        surveyor_email = coalesce(v_set->>'surveyor_email', surveyor_email),
        updated_at = now()
     WHERE id = k.id;
  END IF;
  UPDATE public.bodyshop_claim_replies SET status = 'done', error = NULL, filled = v_filled, not_filled = v_not WHERE id = p_id;
END $$;

-- One trial on a stored mail: bodyshop_step_config.surveyor_mail.reply_test = {"gmail_id": 1, "card_id": 2, "key": "<32+ characters>"}.
-- Shows what would be read to whoever has the key; writes nothing on a car. Taken once.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_reply_take_test(p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb;
BEGIN
  SELECT surveyor_mail->'reply_test' INTO v FROM public.bodyshop_step_config WHERE id = 1 FOR UPDATE;
  IF length(coalesce(v->>'key', '')) < 32 OR v->>'key' IS DISTINCT FROM p_key THEN RETURN NULL; END IF;
  UPDATE public.bodyshop_step_config SET surveyor_mail = surveyor_mail - 'reply_test' WHERE id = 1;
  RETURN public.bodyshop_claim_reply_job((v->>'gmail_id')::bigint, (v->>'card_id')::integer);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_claim_reply_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_claim_replies WHERE status = 'waiting' AND (taken_at IS NULL OR taken_at < now() - interval '10 minutes'))
     AND NOT EXISTS (SELECT 1 FROM public.bodyshop_claim_reply_new()) THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN RETURN; END IF;
  PERFORM net.http_post(
    url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/bodyshop-claim-reply',
    headers := jsonb_build_object('Content-Type', 'application/json'), body := '{}'::jsonb, timeout_milliseconds := 120000);
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_claim_reply_new() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_claim_reply_job(bigint, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_claim_reply_take() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_claim_reply_finish(bigint, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_claim_reply_take_test(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_claim_reply_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_reply_take() TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_reply_finish(bigint, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_reply_take_test(text) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('bodyshop-claim-reply-tick', '3-59/5 * * * *', 'SELECT public.bodyshop_claim_reply_tick();');
  END IF;
END $$;
