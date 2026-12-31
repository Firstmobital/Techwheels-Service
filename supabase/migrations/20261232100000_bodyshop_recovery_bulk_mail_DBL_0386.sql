-- DBL-0386: Insurance Company Outstanding: "Email insurers" sends one separate mail per overdue case, and the replies are read.
--   1. bodyshop_recovery_mail_queue: one row per case. pg_cron calls the edge function bodyshop-recovery-worker, which sends a
--      few mails a minute from bodyshop.techwheels@gmail.com (To: the insurer, CC: the surveyor). Every case is checked again
--      just before its mail goes: a case paid or mailed meanwhile is skipped. A mail that may have gone is never sent twice.
--   2. bodyshop_recovery_replies: each reply to a recovery mail (also to the single "Email" button), read by the same function.
--      A payment (UTR, amount and date written in the mail, sent from the insurer's own domain) goes into Accounts > Payment
--      Inbox as mail evidence. That list's own rules post it: this file adds no other way to post money.
--      Everything else is kept on the case and, if a person has to act, marked for attention.
--   3. The case shows the first lines of the insurer's mail; staff answer it there (edge function bodyshop-recovery-email).
-- Switches in insurance_recon_settings: recovery_bulk_mail (on/off, sending), recovery_reply_read (on/off, replies),
--      recovery_mail_daily_cap (mails in 24 hours).
-- Safe to re-run. Rollback: supabase/sql_checks/rollback/bodyshop_recovery_bulk_mail_rollback_DBL_0386.sql

SET LOCAL lock_timeout = '10s';

INSERT INTO public.insurance_recon_settings (key, value) VALUES
  ('recovery_bulk_mail', 'on'), ('recovery_reply_read', 'on'), ('recovery_mail_daily_cap', '200')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.bodyshop_recovery_mail_queue (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sending', 'sent', 'failed', 'unsure', 'skipped', 'cancelled')),
  min_days integer NOT NULL,
  min_amount numeric NOT NULL,
  gap_days integer NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  note text,
  queued_by uuid NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  taken_at timestamptz,
  done_at timestamptz
);
COMMENT ON TABLE public.bodyshop_recovery_mail_queue IS 'Insurance payment reminders waiting to be sent, one mail per case. DBL-0386.';
CREATE UNIQUE INDEX IF NOT EXISTS bodyshop_recovery_mail_queue_open ON public.bodyshop_recovery_mail_queue (repair_card_id) WHERE status IN ('waiting', 'sending');
CREATE INDEX IF NOT EXISTS bodyshop_recovery_mail_queue_recent ON public.bodyshop_recovery_mail_queue (queued_at DESC);

CREATE TABLE IF NOT EXISTS public.bodyshop_recovery_replies (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gmail_id bigint NOT NULL UNIQUE,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  from_address text,
  subject text,
  received_at timestamptz,
  from_insurer boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  taken_at timestamptz,
  outcome text CHECK (outcome IN ('paid', 'in_process', 'needs_documents', 'rejected', 'wrong_address', 'bounced', 'acknowledged', 'other')),
  summary text,
  found jsonb NOT NULL DEFAULT '{}'::jsonb,
  event_ids bigint[] NOT NULL DEFAULT '{}',
  attention text,
  handled_at timestamptz,
  handled_by uuid,
  answered_at timestamptz,
  answered_by uuid,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.bodyshop_recovery_replies IS 'Replies to insurance payment reminders and what they say. attention = why a person has to look. DBL-0386.';
CREATE INDEX IF NOT EXISTS bodyshop_recovery_replies_card ON public.bodyshop_recovery_replies (repair_card_id, received_at DESC);

-- Read and written only through the functions below.
ALTER TABLE public.bodyshop_recovery_mail_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_recovery_replies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_recovery_mail_queue, public.bodyshop_recovery_replies FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.bodyshop_recovery_mail_queue, public.bodyshop_recovery_replies TO service_role;

-- ── Who may use it ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._bodyshop_recovery_bulk_require()
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_admin() OR public.has_module_modify('bodyshop_recovery') OR public.has_module_modify('accounts'), false) THEN
    RAISE EXCEPTION 'You do not have permission to send recovery emails.' USING ERRCODE = '42501';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public._bodyshop_recovery_insurer_id(p_card_id integer)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  -- the company the Insurance Company Outstanding list shows
  SELECT coalesce((SELECT i.business_company_id FROM public.bodyshop_insurer_identity i WHERE i.repair_card_id = k.id AND i.business_company_id > 0),
                  public.resolve_settings_insurance_company_id(k.insurance_company))
    FROM public.bodyshop_repair_cards k WHERE k.id = p_card_id
$$;

-- ── What would be sent for these cases, and why a case is left out ──────────
CREATE OR REPLACE FUNCTION public._bodyshop_recovery_bulk_rows(p_card_ids integer[], p_min_days integer, p_min_amount numeric, p_gap_days integer)
RETURNS TABLE (repair_card_id integer, job_card_no text, reg_number text, insurance_company text, policy_number text, claim_number text,
  invoice_number text, invoice_date date, insurance_receivable numeric, amount_received numeric, outstanding numeric, ageing_days integer,
  to_emails text[], cc_emails text[], surveyor_name text, last_sent_at timestamptz, queued boolean, skip text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH c AS (
    SELECT k.*, s.invoice_number AS inv_no, s.invoice_date AS inv_date, s.do_amount AS s_do, greatest(0, coalesce(s.insurance_due_amount, 0)) AS due,
           greatest(0, timezone('Asia/Kolkata', now())::date - s.invoice_date) AS age,
           i.display_name, i.claim_email, i.intimation_email, st.last_sent_at AS last_at,
           right(regexp_replace(coalesce(k.surveyor_contact, ''), '\D', '', 'g'), 10) AS phone,
           public.bodyshop_surveyor_name_parts(k.surveyor_name) AS parts
      FROM public.bodyshop_repair_cards k
      JOIN public.bodyshop_settlements s ON s.repair_card_id = k.id
      LEFT JOIN public.settings_insurance_companies i ON i.id = public._bodyshop_recovery_insurer_id(k.id)
      LEFT JOIN public.bodyshop_insurance_recovery_state st ON st.repair_card_id = k.id
     WHERE k.id = ANY (p_card_ids)
  ), a AS (
    SELECT c.*,
      ARRAY(SELECT x FROM unnest(coalesce(nullif(public.bodyshop_mail_list(c.claim_email), '{}'), public.bodyshop_mail_list(c.intimation_email), '{}')) x
             WHERE NOT public.bodyshop_recovery_email_unsuitable(x)) AS to_list,
      -- the surveyor's address: on the case, else in the surveyor list by mobile, else by full name. Two different addresses: none is used.
      coalesce((public.bodyshop_mail_list(c.surveyor_email))[1],
        (SELECT min(lower(btrim(v.surveyor_email))) FROM public.settings_bodyshop_surveyors v
          WHERE v.surveyor_email ~ '@' AND length(c.phone) = 10 AND right(regexp_replace(coalesce(v.surveyor_contact_number, ''), '\D', '', 'g'), 10) = c.phone
         HAVING count(DISTINCT lower(btrim(v.surveyor_email))) = 1),
        (SELECT min(lower(btrim(v.surveyor_email))) FROM public.settings_bodyshop_surveyors v
          WHERE v.surveyor_email ~ '@' AND cardinality(c.parts) >= 2 AND public.bodyshop_surveyor_name_parts(v.surveyor_name) = c.parts
         HAVING count(DISTINCT lower(btrim(v.surveyor_email))) = 1)) AS surveyor_mail
      FROM c
  ), q AS (
    SELECT a.*, EXISTS (SELECT 1 FROM public.bodyshop_recovery_mail_queue w WHERE w.repair_card_id = a.id AND w.status IN ('waiting', 'sending')) AS is_queued,
           (SELECT max(w.done_at) FROM public.bodyshop_recovery_mail_queue w WHERE w.repair_card_id = a.id AND w.status = 'unsure') AS unsure_at,
           (SELECT coalesce(sum(l.amount), 0) FROM public.bodyshop_settlement_lines l
             WHERE l.repair_card_id = a.id AND NOT l.is_reversed AND l.party = 'insurance' AND l.line_type = 'do_component') AS got
      FROM a
  )
  SELECT q.id, q.job_card_no::text, q.reg_number::text, coalesce(q.display_name, nullif(btrim(q.insurance_company), '')), nullif(btrim(q.insurance_policy_no), ''),
         nullif(btrim(q.claim_intimation_no), ''), q.inv_no::text, q.inv_date, q.s_do, round(q.got, 2), round(q.due, 2), q.age,
         q.to_list, coalesce(public.bodyshop_mail_list(q.surveyor_mail), '{}'), nullif(btrim(q.surveyor_name), ''), q.last_at, q.is_queued,
         CASE WHEN coalesce(q.overall_status, '') = 'cancelled' THEN 'The case is cancelled'
              WHEN q.due <= 0 THEN 'Nothing is outstanding'
              WHEN q.inv_date IS NULL THEN 'No invoice date'
              WHEN q.age < p_min_days THEN 'Only ' || q.age || ' days old'
              WHEN q.due < p_min_amount THEN 'Below the smallest amount'
              WHEN cardinality(q.to_list) = 0 THEN 'No email address for this insurer in Settings'
              WHEN nullif(btrim(q.claim_intimation_no), '') IS NULL AND nullif(btrim(q.reg_number), '') IS NULL THEN 'No claim number and no vehicle number'
              WHEN greatest(q.last_at, q.unsure_at) > now() - make_interval(days => p_gap_days) THEN
                'Mailed on ' || to_char(greatest(q.last_at, q.unsure_at) AT TIME ZONE 'Asia/Kolkata', 'DD Mon') END
    FROM q ORDER BY coalesce(q.display_name, q.insurance_company), q.age DESC NULLS LAST, q.id
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_bulk_preview(p_card_ids integer[], p_min_days integer DEFAULT 31, p_min_amount numeric DEFAULT 1, p_gap_days integer DEFAULT 7)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM public._bodyshop_recovery_bulk_require();
  IF cardinality(p_card_ids) > 2000 THEN RAISE EXCEPTION 'Too many cases at once' USING ERRCODE = '23514'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(r) || jsonb_build_object('skip', CASE WHEN r.queued THEN 'Already waiting to be sent' ELSE r.skip END)), '[]'::jsonb)
            FROM public._bodyshop_recovery_bulk_rows(p_card_ids, greatest(p_min_days, 0), greatest(p_min_amount, 0), greatest(p_gap_days, 1)) r);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_bulk_queue(p_card_ids integer[], p_min_days integer DEFAULT 31, p_min_amount numeric DEFAULT 1, p_gap_days integer DEFAULT 7)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE v_n integer;
BEGIN
  PERFORM public._bodyshop_recovery_bulk_require();
  IF coalesce(cardinality(p_card_ids), 0) = 0 THEN RAISE EXCEPTION 'Choose at least one case' USING ERRCODE = '23514'; END IF;
  IF cardinality(p_card_ids) > 2000 THEN RAISE EXCEPTION 'Too many cases at once' USING ERRCODE = '23514'; END IF;
  IF (SELECT s.value FROM public.insurance_recon_settings s WHERE s.key = 'recovery_bulk_mail') IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Sending to all insurers is switched off' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.bodyshop_recovery_mail_queue (repair_card_id, min_days, min_amount, gap_days, queued_by)
  SELECT r.repair_card_id, greatest(p_min_days, 0), greatest(p_min_amount, 0), greatest(p_gap_days, 1), auth.uid()
    FROM public._bodyshop_recovery_bulk_rows(p_card_ids, greatest(p_min_days, 0), greatest(p_min_amount, 0), greatest(p_gap_days, 1)) r
   WHERE r.skip IS NULL AND NOT r.queued
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (auth.uid(), 'bodyshop_recovery_bulk_mail_queued', 'bodyshop_recovery_mail_queue', 'bulk',
          jsonb_build_object('cases', v_n, 'min_days', p_min_days, 'min_amount', p_min_amount, 'gap_days', p_gap_days));
  RETURN jsonb_build_object('queued', v_n);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_bulk_cancel()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE v_n integer;
BEGIN
  PERFORM public._bodyshop_recovery_bulk_require();
  UPDATE public.bodyshop_recovery_mail_queue SET status = 'cancelled', done_at = now(), note = 'Stopped' WHERE status = 'waiting';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (auth.uid(), 'bodyshop_recovery_bulk_mail_stopped', 'bodyshop_recovery_mail_queue', 'bulk', jsonb_build_object('cases', v_n));
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION public._bodyshop_recovery_mails_left()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT greatest(0, coalesce((SELECT CASE WHEN s.value ~ '^\d{1,4}$' THEN s.value::integer END FROM public.insurance_recon_settings s WHERE s.key = 'recovery_mail_daily_cap'), 200)
    - (SELECT count(*)::integer FROM public.bodyshop_surveyor_emails e WHERE e.kind = 'insurance_recovery' AND e.created_at > now() - interval '24 hours'))
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_bulk_status()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM public._bodyshop_recovery_bulk_require();
  RETURN jsonb_build_object(
    'waiting', (SELECT count(*) FROM public.bodyshop_recovery_mail_queue WHERE status IN ('waiting', 'sending')),
    'sent', (SELECT count(*) FROM public.bodyshop_recovery_mail_queue WHERE status = 'sent' AND done_at > now() - interval '24 hours'),
    'left_today', public._bodyshop_recovery_mails_left(),
    'problems', (SELECT coalesce(jsonb_agg(jsonb_build_object('repair_card_id', p.repair_card_id, 'job_card_no', k.job_card_no, 'status', p.status, 'note', p.note) ORDER BY p.done_at DESC), '[]'::jsonb)
                   FROM (SELECT * FROM public.bodyshop_recovery_mail_queue WHERE status IN ('failed', 'unsure', 'skipped') AND done_at > now() - interval '3 days'
                          ORDER BY done_at DESC LIMIT 100) p JOIN public.bodyshop_repair_cards k ON k.id = p.repair_card_id));
END $$;

-- ── The worker takes a few mails (server only) ──────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_recovery_bulk_take()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE w public.bodyshop_recovery_mail_queue; r record; st public.bodyshop_insurance_recovery_state; v jsonb := '[]'::jsonb; v_doc jsonb; v_left integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(883486) THEN RETURN v; END IF;
  -- A run that never reported back may have sent its mail: a person checks the Sent folder.
  UPDATE public.bodyshop_recovery_mail_queue SET status = 'unsure', done_at = now(), note = 'The mail may have gone. Look in the Sent folder of bodyshop.techwheels@gmail.com.'
   WHERE status = 'sending' AND taken_at < now() - interval '10 minutes';
  IF (SELECT s.value FROM public.insurance_recon_settings s WHERE s.key = 'recovery_bulk_mail') IS DISTINCT FROM 'on' THEN RETURN v; END IF;
  -- one run at a time: mails in hand are not counted as sent yet
  IF EXISTS (SELECT 1 FROM public.bodyshop_recovery_mail_queue WHERE status = 'sending') THEN RETURN v; END IF;
  v_left := least(4, public._bodyshop_recovery_mails_left());
  IF v_left = 0 THEN RETURN v; END IF;
  FOR w IN SELECT * FROM public.bodyshop_recovery_mail_queue WHERE status = 'waiting' ORDER BY id LIMIT 20 FOR UPDATE SKIP LOCKED LOOP
    EXIT WHEN jsonb_array_length(v) >= v_left;
    SELECT * INTO r FROM public._bodyshop_recovery_bulk_rows(ARRAY[w.repair_card_id], w.min_days, w.min_amount, w.gap_days);
    IF NOT FOUND OR r.skip IS NOT NULL THEN
      UPDATE public.bodyshop_recovery_mail_queue SET status = 'skipped', done_at = now(), note = coalesce(r.skip, 'The case was not found') WHERE id = w.id;
      CONTINUE;
    END IF;
    INSERT INTO public.bodyshop_insurance_recovery_state (repair_card_id) VALUES (w.repair_card_id) ON CONFLICT (repair_card_id) DO NOTHING;
    SELECT * INTO st FROM public.bodyshop_insurance_recovery_state WHERE repair_card_id = w.repair_card_id FOR UPDATE;
    CONTINUE WHEN st.sending_until > now(); -- someone sends it by hand just now
    UPDATE public.bodyshop_insurance_recovery_state SET sending_until = now() + interval '8 minutes', updated_at = now() WHERE repair_card_id = w.repair_card_id;
    UPDATE public.bodyshop_recovery_mail_queue SET status = 'sending', taken_at = now(), attempts = attempts + 1 WHERE id = w.id;
    SELECT jsonb_build_object('storage_bucket', d.storage_bucket, 'storage_path', d.storage_path, 'file_name', d.file_name, 'drive_file_id', d.drive_file_id, 'drive_url', d.drive_url)
      INTO v_doc FROM public.bodyshop_repair_card_documents d WHERE d.repair_card_id = w.repair_card_id AND d.doc_key = 'doc_invoice' LIMIT 1;
    v := v || (to_jsonb(r) || jsonb_build_object('id', w.id, 'thread_message_id', st.recovery_thread_message_id, 'invoice_document', v_doc));
  END LOOP;
  RETURN v;
END $$;

-- p_status: sent / failed / unsure, or retry when nothing left the mailbox (Gmail login or connection)
CREATE OR REPLACE FUNCTION public.bodyshop_recovery_bulk_finish(p_id bigint, p_status text, p_mail jsonb DEFAULT '{}'::jsonb, p_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE w public.bodyshop_recovery_mail_queue; v_status text := p_status;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('sent', 'failed', 'unsure', 'retry') THEN RAISE EXCEPTION 'Invalid status %', p_status USING ERRCODE = '22023'; END IF;
  SELECT * INTO w FROM public.bodyshop_recovery_mail_queue WHERE id = p_id FOR UPDATE;
  -- 'unsure' set by the clock: a late report is still the truth
  IF NOT FOUND OR w.status NOT IN ('sending', 'unsure') THEN RETURN; END IF;
  IF p_status = 'retry' THEN
    v_status := CASE WHEN w.attempts >= 3 THEN 'failed' ELSE 'waiting' END;
    UPDATE public.bodyshop_insurance_recovery_state SET sending_until = NULL WHERE repair_card_id = w.repair_card_id;
  ELSE
    PERFORM public.bodyshop_recovery_email_finish(p_card_id := w.repair_card_id, p_user := w.queued_by, p_status := p_status,
      p_to := ARRAY(SELECT jsonb_array_elements_text(p_mail->'to')), p_cc := ARRAY(SELECT jsonb_array_elements_text(p_mail->'cc')),
      p_subject := p_mail->>'subject', p_body_text := p_mail->>'text', p_attachments := coalesce(p_mail->'attachments', '[]'::jsonb),
      p_error := p_error, p_message_id := p_mail->>'message_id', p_in_reply_to := p_mail->>'in_reply_to');
  END IF;
  UPDATE public.bodyshop_recovery_mail_queue SET status = v_status, note = left(p_error, 500), done_at = CASE WHEN v_status <> 'waiting' THEN now() END WHERE id = p_id;
END $$;

-- ── Replies ─────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._bodyshop_recovery_from_insurer(p_card_id integer, p_from text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.settings_insurance_companies i
      CROSS JOIN LATERAL unnest(coalesce(public.bodyshop_mail_list(i.claim_email), '{}') || coalesce(public.bodyshop_mail_list(i.intimation_email), '{}')) x
      CROSS JOIN LATERAL (SELECT split_part(x, '@', 2) AS dom, lower(split_part(btrim(p_from), '@', 2)) AS sender) y
     WHERE i.id = public._bodyshop_recovery_insurer_id(p_card_id)
       AND y.dom !~ '^(gmail|googlemail|yahoo|ymail|rediffmail|hotmail|outlook|live|icloud)\.'
       AND (y.sender = y.dom OR right(y.sender, length(y.dom) + 1) = '.' || y.dom))
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_reply_new()
RETURNS TABLE (gmail_id bigint, repair_card_id integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH sent AS (
    SELECT e.repair_card_id AS card, e.created_at AS sent_at, own.gmail_thread_id AS thread,
           upper(regexp_replace(coalesce(k.reg_number, ''), '[^A-Za-z0-9]', '', 'g')) AS reg, public.normalize_insurance_claim_no(k.claim_intimation_no) AS claim
      FROM public.bodyshop_surveyor_emails e
      JOIN public.bodyshop_repair_cards k ON k.id = e.repair_card_id
      LEFT JOIN public.gmail_messages own ON own.rfc_message_id = e.gmail_message_id
     WHERE e.kind = 'insurance_recovery' AND e.status = 'sent' AND e.created_at > now() - interval '90 days'
  ), mail AS (
    SELECT m.id, m.gmail_thread_id, m.from_address, m.subject, m.received_at, upper(regexp_replace(coalesce(m.subject, ''), '[^A-Za-z0-9]', '', 'g')) AS subj
      FROM public.gmail_messages m
     WHERE m.received_at > (SELECT min(s.sent_at) FROM sent s) AND m.status = 'stored' AND NOT coalesce(m.is_sent, false)
       AND lower(coalesce(m.from_address, '')) <> lower(m.mailbox) AND NOT coalesce(m.labels, '{}') && ARRAY['SPAM', 'TRASH']
       AND NOT EXISTS (SELECT 1 FROM public.bodyshop_recovery_replies r WHERE r.gmail_id = m.id)
  )
  SELECT DISTINCT ON (m.id) m.id, s.card
    FROM mail m JOIN sent s ON m.received_at > s.sent_at
     AND (m.gmail_thread_id = s.thread
          -- an insurer's ticket system answers outside the conversation, with our subject
          OR m.subject ~* 'payment pending' AND (length(s.claim) >= 6 AND position(s.claim IN m.subj) > 0 OR length(s.reg) >= 8 AND position(s.reg IN m.subj) > 0)
             AND public._bodyshop_recovery_from_insurer(s.card, m.from_address))
   ORDER BY m.id, coalesce(m.gmail_thread_id = s.thread, false) DESC, s.sent_at DESC
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_reply_take()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE v jsonb;
BEGIN
  IF (SELECT s.value FROM public.insurance_recon_settings s WHERE s.key = 'recovery_reply_read') IS DISTINCT FROM 'on' THEN RETURN '[]'::jsonb; END IF;
  INSERT INTO public.bodyshop_recovery_replies (gmail_id, repair_card_id, from_address, subject, received_at, from_insurer)
  SELECT n.gmail_id, n.repair_card_id, lower(m.from_address), left(m.subject, 500), m.received_at, public._bodyshop_recovery_from_insurer(n.repair_card_id, m.from_address)
    FROM public.bodyshop_recovery_reply_new() n JOIN public.gmail_messages m ON m.id = n.gmail_id
  ON CONFLICT (gmail_id) DO NOTHING;
  UPDATE public.bodyshop_recovery_replies SET status = 'failed', error = coalesce(error, 'The mail could not be read.'), attention = 'Could not be read. Open it in Gmail'
   WHERE status = 'waiting' AND attempts >= 3 AND taken_at < now() - interval '10 minutes';
  WITH t AS (
    UPDATE public.bodyshop_recovery_replies r SET attempts = attempts + 1, taken_at = now()
     WHERE r.id IN (SELECT x.id FROM public.bodyshop_recovery_replies x
                     WHERE x.status = 'waiting' AND x.attempts < 3 AND (x.taken_at IS NULL OR x.taken_at < now() - interval '10 minutes')
                     ORDER BY x.received_at LIMIT 3 FOR UPDATE SKIP LOCKED)
    RETURNING r.*)
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'from_address', m.from_address, 'from_name', m.from_name, 'subject', m.subject, 'received_at', m.received_at,
           'text', left(m.body_text, 40000), 'html', CASE WHEN btrim(coalesce(m.body_text, '')) = '' THEN left(m.body_html, 200000) END,
           'reg_number', k.reg_number, 'claim_no', k.claim_intimation_no, 'invoice_no', s.invoice_number,
           'files', coalesce((SELECT jsonb_agg(jsonb_build_object('name', a.file_name, 'type', a.content_type, 'bytes', a.size_bytes, 'bucket', a.storage_bucket, 'path', a.storage_path) ORDER BY a.position)
                                FROM public.gmail_attachments a WHERE a.message_id = m.id AND a.storage_path IS NOT NULL), '[]'::jsonb)) ORDER BY t.received_at), '[]'::jsonb)
    INTO v FROM t JOIN public.gmail_messages m ON m.id = t.gmail_id JOIN public.bodyshop_repair_cards k ON k.id = t.repair_card_id
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = k.id;
  RETURN v;
END $$;

-- p_found: { outcome, summary, expected_on, needs[], payments: [{ kind: main|gst, net, gst, tds, utr, paid_on, sure }] }
CREATE OR REPLACE FUNCTION public.bodyshop_recovery_reply_finish(p_id bigint, p_found jsonb, p_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  r public.bodyshop_recovery_replies; k public.bodyshop_repair_cards; m public.gmail_messages; p record; e jsonb;
  v_outcome text := p_found->>'outcome'; v_insurer text; v_url text; v_why text; v_events bigint[] := '{}'; v_attention text; v_remark text;
  v_today date := timezone('Asia/Kolkata', now())::date;
BEGIN
  SELECT * INTO r FROM public.bodyshop_recovery_replies WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'waiting' THEN RETURN; END IF;
  IF p_error IS NOT NULL THEN
    UPDATE public.bodyshop_recovery_replies SET error = left(p_error, 500), status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'waiting' END,
           attention = CASE WHEN attempts >= 3 THEN 'Could not be read. Open it in Gmail' END WHERE id = p_id;
    RETURN;
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = r.repair_card_id;
  SELECT * INTO m FROM public.gmail_messages WHERE id = r.gmail_id;

  IF v_outcome = 'paid' THEN
    SELECT coalesce(public.normalize_insurer_for_recon(i.display_name), i.display_name) INTO v_insurer
      FROM public.settings_insurance_companies i WHERE i.id = public._bodyshop_recovery_insurer_id(k.id);
    v_url := 'https://mail.google.com/mail/u/?authuser=' || replace(m.mailbox, '@', '%40') || '#all/' || m.gmail_message_id;
    IF jsonb_array_length(coalesce(p_found->'payments', '[]'::jsonb)) = 0 THEN v_attention := 'Says it is paid, but gives no UTR or amount'; END IF;
    FOR p IN SELECT x.value AS v, x.ordinality AS n FROM jsonb_array_elements(coalesce(p_found->'payments', '[]'::jsonb)) WITH ORDINALITY x LOOP
      v_why := CASE
        WHEN NOT r.from_insurer THEN 'The sender is not at the insurance company'
        WHEN (p.v->>'sure')::boolean IS NOT TRUE THEN 'UTR, amount or date is missing or could not be confirmed in the mail text'
        WHEN (p.v->>'paid_on')::date > v_today OR (p.v->>'paid_on')::date < v_today - 730 THEN 'The payment date looks wrong'
        WHEN v_insurer IS NULL OR public.normalize_insurance_claim_no(k.claim_intimation_no) IS NULL THEN 'The case has no insurer or claim number' END;
      IF v_why IS NULL THEN
        BEGIN
          e := public.ingest_insurance_recon_event(jsonb_strip_nulls(jsonb_build_object(
            'source_event_id', m.gmail_thread_id || ':' || m.gmail_message_id || ':recovery_reply_' || p.n, 'source_system', 'recovery_reply',
            'event_type', 'mailbox_evidence', 'evidence_type', 'insurer_payment_advice', 'insurer', v_insurer, 'claim_raw', k.claim_intimation_no, 'vehicle', k.reg_number,
            'email_subject', m.subject, 'source_email_received_at', m.received_at, 'email_date_ist', to_char(m.received_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'),
            'gmail_references', v_url || ' | Gmail ' || m.gmail_message_id || '; sender ' || m.from_address || ' | Reply to our payment reminder',
            'extracted_payment', jsonb_build_object('parse_status', 'parsed', 'source_facts', jsonb_strip_nulls(
              CASE WHEN p.v->>'kind' = 'gst' THEN jsonb_build_object('gst_inr', p.v->'net')
                   ELSE jsonb_build_object('net_paid_inr', p.v->'net', 'gst_inr', p.v->'gst', 'tds_inr', p.v->'tds') END
              || jsonb_build_object('utr', p.v->>'utr', 'payment_date', p.v->>'paid_on'))))));
          v_events := v_events || (e->>'event_id')::bigint;
        EXCEPTION WHEN others THEN
          IF SQLSTATE IN ('57014', '55P03', '40P01') THEN RAISE; END IF;
          v_why := 'Could not be added to the Payment Inbox: ' || left(SQLERRM, 150);
        END;
      END IF;
      v_attention := coalesce(v_attention, v_why);
    END LOOP;
  ELSE
    v_attention := CASE v_outcome WHEN 'needs_documents' THEN 'The insurer asks for something' WHEN 'rejected' THEN 'The insurer refuses or disputes the payment'
      WHEN 'wrong_address' THEN 'Wrong address: check the email in Settings' WHEN 'bounced' THEN 'The mail was not delivered: check the address' WHEN 'other' THEN 'Read this reply' END;
  END IF;

  UPDATE public.bodyshop_recovery_replies SET status = 'done', error = NULL, outcome = v_outcome, summary = left(p_found->>'summary', 500), found = p_found,
         event_ids = v_events, attention = v_attention WHERE id = p_id;

  -- The remark on the case, unless a person wrote one
  IF v_outcome IN ('paid', 'in_process', 'needs_documents', 'rejected') AND nullif(btrim(p_found->>'summary'), '') IS NOT NULL THEN
    v_remark := left('Mail reply ' || to_char(r.received_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY') || ': ' || (p_found->>'summary'), 500);
    UPDATE public.bodyshop_settlements SET do_recovery_remark = v_remark, updated_by = 'recovery-reply@system', updated_at = now()
     WHERE repair_card_id = k.id AND (nullif(btrim(do_recovery_remark), '') IS NULL OR do_recovery_remark LIKE 'Mail reply __ ___ ____: %');
  END IF;
END $$;

-- ── Showing and answering ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._bodyshop_recovery_can_answer(r public.bodyshop_recovery_replies)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT coalesce(r.outcome, '') <> 'bounced' AND coalesce(r.from_address, '') ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' AND NOT public.bodyshop_recovery_email_unsuitable(r.from_address)
$$;

-- everyone else who was on the insurer's mail, as "Reply all" does
CREATE OR REPLACE FUNCTION public._bodyshop_recovery_reply_cc(p_gmail_id bigint)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT coalesce(array_agg(DISTINCT a.x ORDER BY a.x), '{}') FROM (
    SELECT lower(btrim(e->>'address')) AS x, lower(m.mailbox) AS own, lower(btrim(m.from_address)) AS sender
      FROM public.gmail_messages m CROSS JOIN LATERAL jsonb_array_elements(coalesce(m.to_addresses, '[]'::jsonb) || coalesce(m.cc_addresses, '[]'::jsonb)) e
     WHERE m.id = p_gmail_id) a
   WHERE a.x ~ '^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$' AND a.x NOT IN (a.own, a.sender) AND NOT public.bodyshop_recovery_email_unsuitable(a.x)
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_reply_context(p_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r public.bodyshop_recovery_replies; v jsonb;
BEGIN
  PERFORM public._bodyshop_recovery_bulk_require();
  SELECT * INTO r FROM public.bodyshop_recovery_replies WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This mail was not found. Refresh the page.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public._bodyshop_recovery_can_answer(r) THEN RAISE EXCEPTION 'This address does not take replies.' USING ERRCODE = '23514'; END IF;
  SELECT jsonb_build_object('repair_card_id', r.repair_card_id, 'to', jsonb_build_array(r.from_address), 'cc', to_jsonb(public._bodyshop_recovery_reply_cc(m.id)),
           'subject', CASE WHEN m.subject ~* '^\s*re\s*:' THEN m.subject ELSE 'Re: ' || coalesce(m.subject, '') END,
           'message_id', m.rfc_message_id, 'references', nullif(concat_ws(' ', st.recovery_thread_message_id, m.rfc_message_id), ''), 'last_sent_at', st.last_sent_at)
    INTO v FROM public.gmail_messages m LEFT JOIN public.bodyshop_insurance_recovery_state st ON st.repair_card_id = r.repair_card_id WHERE m.id = r.gmail_id;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_reply_answered(p_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM public._bodyshop_recovery_bulk_require();
  UPDATE public.bodyshop_recovery_replies SET answered_at = now(), answered_by = auth.uid(), handled_at = coalesce(handled_at, now()), handled_by = coalesce(handled_by, auth.uid()) WHERE id = p_id;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_replies_list(p_card_ids integer[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM public._bodyshop_recovery_bulk_require();
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'repair_card_id', r.repair_card_id, 'job_card_no', k.job_card_no, 'reg_number', k.reg_number,
            'from_name', m.from_name, 'from_address', r.from_address, 'subject', r.subject, 'received_at', r.received_at,
            'excerpt', coalesce(nullif(r.found->>'excerpt', ''), left(m.body_text, 3000)), 'answered_at', r.answered_at,
            'can_reply', public._bodyshop_recovery_can_answer(r), 'reply_cc', to_jsonb(public._bodyshop_recovery_reply_cc(r.gmail_id)),
            'has_invoice', EXISTS (SELECT 1 FROM public.bodyshop_repair_card_documents d WHERE d.repair_card_id = r.repair_card_id AND d.doc_key = 'doc_invoice'),
            'status', r.status, 'outcome', r.outcome, 'summary', r.summary,
            'needs', coalesce(r.found->'needs', '[]'::jsonb), 'payments', coalesce(r.found->'payments', '[]'::jsonb), 'in_payment_inbox', cardinality(r.event_ids) > 0,
            'attention', r.attention, 'handled_at', r.handled_at,
            'mail_url', 'https://mail.google.com/mail/u/?authuser=' || replace(m.mailbox, '@', '%40') || '#all/' || m.gmail_thread_id)
            ORDER BY (r.attention IS NOT NULL AND r.handled_at IS NULL) DESC, r.received_at DESC), '[]'::jsonb)
            FROM (SELECT * FROM public.bodyshop_recovery_replies x WHERE p_card_ids IS NULL OR x.repair_card_id = ANY (p_card_ids)
                   ORDER BY (x.attention IS NOT NULL AND x.handled_at IS NULL) DESC, x.received_at DESC LIMIT 300) r
            JOIN public.bodyshop_repair_cards k ON k.id = r.repair_card_id LEFT JOIN public.gmail_messages m ON m.id = r.gmail_id);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_reply_handled(p_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM public._bodyshop_recovery_bulk_require();
  UPDATE public.bodyshop_recovery_replies SET handled_at = now(), handled_by = auth.uid() WHERE id = p_id AND handled_at IS NULL;
END $$;

-- ── Clock ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_recovery_worker_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT (EXISTS (SELECT 1 FROM public.bodyshop_recovery_mail_queue WHERE status = 'sending' AND taken_at < now() - interval '10 minutes')
          OR EXISTS (SELECT 1 FROM public.bodyshop_recovery_mail_queue WHERE status = 'waiting') AND public._bodyshop_recovery_mails_left() > 0
          -- new mails arrive every 5 minutes
          OR extract(minute FROM now())::integer % 5 = 4
             AND (EXISTS (SELECT 1 FROM public.bodyshop_recovery_replies WHERE status = 'waiting') OR EXISTS (SELECT 1 FROM public.bodyshop_recovery_reply_new()))) THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN RETURN; END IF;
  PERFORM net.http_post(url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/bodyshop-recovery-worker',
    headers := jsonb_build_object('Content-Type', 'application/json'), body := '{}'::jsonb, timeout_milliseconds := 120000);
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['_bodyshop_recovery_bulk_require()', '_bodyshop_recovery_insurer_id(integer)', '_bodyshop_recovery_bulk_rows(integer[],integer,numeric,integer)',
    '_bodyshop_recovery_mails_left()', '_bodyshop_recovery_can_answer(public.bodyshop_recovery_replies)', '_bodyshop_recovery_reply_cc(bigint)', '_bodyshop_recovery_from_insurer(integer,text)', 'bodyshop_recovery_bulk_take()', 'bodyshop_recovery_bulk_finish(bigint,text,jsonb,text)',
    'bodyshop_recovery_reply_new()', 'bodyshop_recovery_reply_take()', 'bodyshop_recovery_reply_finish(bigint,jsonb,text)', 'bodyshop_recovery_worker_tick()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['bodyshop_recovery_bulk_preview(integer[],integer,numeric,integer)', 'bodyshop_recovery_bulk_queue(integer[],integer,numeric,integer)',
    'bodyshop_recovery_bulk_cancel()', 'bodyshop_recovery_bulk_status()', 'bodyshop_recovery_replies_list(integer[])', 'bodyshop_recovery_reply_handled(bigint)',
    'bodyshop_recovery_reply_context(bigint)', 'bodyshop_recovery_reply_answered(bigint)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('bodyshop-recovery-worker-tick', '* * * * *', 'SELECT public.bodyshop_recovery_worker_tick();');
  END IF;
END $$;
