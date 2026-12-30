-- DBL-0342b: Fixes after production review — gmail_messages + insurer_mail_readings recipient discovery,
-- send permission (modify-only, not view), intimation_email fallback.
-- Apply after 20261231710000_bodyshop_recovery_insurance_email_DBL_0342.sql.
-- Rollback: supabase/sql_checks/rollback/bodyshop_recovery_insurance_email_fixes_rollback_DBL_0342b.sql

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public._bodyshop_gmail_json_email(p_elem jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT public._bodyshop_recovery_email_extract_addr(btrim(coalesce(p_elem->>'address', '')));
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_may_send(p_card_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(
    public.is_admin()
      OR public.has_module_modify('bodyshop_recovery')
      OR public.has_module_modify('accounts'),
    false
  )
  AND EXISTS (
    SELECT 1 FROM public.bodyshop_repair_cards c
     WHERE c.id = p_card_id AND coalesce(c.overall_status, 'active') <> 'cancelled'
  );
$$;
REVOKE ALL ON FUNCTION public.bodyshop_recovery_email_may_send(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_recovery_email_may_send(integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_may_act(p_card_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.bodyshop_recovery_email_may_send(p_card_id);
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_suggest_recipients(p_card_id integer)
RETURNS TABLE (email text, source text, priority smallint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_claim text;
  v_insurer_id integer;
  v_master text;
  v_intimation text;
  v_insurer_name text;
BEGIN
  IF NOT public.bodyshop_recovery_email_may_send(p_card_id) THEN RETURN; END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN; END IF;
  v_claim := public.normalize_insurance_claim_no(k.claim_intimation_no);
  v_insurer_id := public.resolve_settings_insurance_company_id(k.insurance_company);
  v_insurer_name := lower(btrim(coalesce(k.insurance_company, '')));
  SELECT nullif(btrim(s.claim_email), ''), nullif(btrim(s.intimation_email), ''), lower(btrim(s.display_name))
    INTO v_master, v_intimation, v_insurer_name
    FROM public.settings_insurance_companies s WHERE s.id = v_insurer_id;
  IF v_insurer_name IS NULL OR v_insurer_name = '' THEN
    v_insurer_name := lower(btrim(coalesce(k.insurance_company, '')));
  END IF;

  IF v_master IS NOT NULL THEN
    RETURN QUERY
      SELECT DISTINCT u.addr, 'insurer_master_claim_email'::text, 10::smallint
        FROM unnest(public.bodyshop_mail_list(v_master)) AS u(addr)
       WHERE u.addr IS NOT NULL AND NOT public.bodyshop_recovery_email_unsuitable(u.addr);
  END IF;

  IF v_intimation IS NOT NULL THEN
    RETURN QUERY
      SELECT DISTINCT u.addr, 'insurer_master_intimation_email'::text, 11::smallint
        FROM unnest(public.bodyshop_mail_list(v_intimation)) AS u(addr)
       WHERE u.addr IS NOT NULL AND NOT public.bodyshop_recovery_email_unsuitable(u.addr);
  END IF;

  IF to_regclass('public.insurer_mail_readings') IS NOT NULL
     AND to_regclass('public.gmail_messages') IS NOT NULL
     AND v_insurer_id IS NOT NULL THEN
  RETURN QUERY
    SELECT sub.addr, 'gmail_insurer_inbound'::text, 14::smallint
      FROM (
        SELECT lower(btrim(g.from_address)) AS addr,
               max(coalesce(g.received_at, g.sent_at, g.created_at)) AS latest
          FROM public.insurer_mail_readings r
          JOIN public.gmail_messages g ON g.id = r.message_id
         WHERE lower(btrim(coalesce(g.mailbox, ''))) = 'bodyshop.techwheels@gmail.com'
           AND NOT coalesce(g.is_sent, false)
           AND btrim(coalesce(g.from_address, '')) <> ''
           AND lower(btrim(g.from_address)) <> 'bodyshop.techwheels@gmail.com'
           AND (
             public.resolve_settings_insurance_company_id(r.insurer) = v_insurer_id
             OR (v_insurer_name <> '' AND lower(btrim(coalesce(r.insurer, ''))) = v_insurer_name)
           )
           AND (v_claim IS NULL OR v_claim = '' OR public.normalize_insurance_claim_no(r.claim) IS DISTINCT FROM v_claim)
         GROUP BY 1
         ORDER BY latest DESC NULLS LAST
         LIMIT 25
      ) sub
     WHERE NOT public.bodyshop_recovery_email_unsuitable(sub.addr);
  END IF;

  RETURN QUERY
    SELECT DISTINCT lower(btrim(x)) AS email, 'case_outbound'::text, 20::smallint
      FROM public.bodyshop_surveyor_emails e
      CROSS JOIN LATERAL unnest(e.to_emails || e.cc_emails) x
     WHERE e.repair_card_id = p_card_id AND e.status = 'sent'
       AND e.kind IN ('invoice_do', 'claim_intimation', 'insurance_recovery')
       AND NOT public.bodyshop_recovery_email_unsuitable(lower(btrim(x)));

  IF v_claim IS NOT NULL AND v_claim <> '' THEN
    RETURN QUERY
      SELECT DISTINCT public._bodyshop_recovery_email_extract_addr(
               btrim(substring(e.gmail_references FROM 'sender \(([^)]+)\)'))), 'claim_recon_inbound'::text, 30::smallint
        FROM public.insurance_recon_events e
       WHERE e.effective_status = 'active' AND e.claim_norm = v_claim
         AND btrim(coalesce(e.gmail_references, '')) <> ''
         AND public._bodyshop_recovery_email_extract_addr(btrim(substring(e.gmail_references FROM 'sender \(([^)]+)\)'))) IS NOT NULL
         AND NOT public.bodyshop_recovery_email_unsuitable(public._bodyshop_recovery_email_extract_addr(
               btrim(substring(e.gmail_references FROM 'sender \(([^)]+)\)'))))
       LIMIT 40;

    IF to_regclass('public.insurer_mail_readings') IS NOT NULL
       AND to_regclass('public.gmail_messages') IS NOT NULL THEN
      RETURN QUERY
        SELECT DISTINCT lower(btrim(g.from_address)), 'gmail_claim_inbound'::text, 28::smallint
          FROM public.insurer_mail_readings r
          JOIN public.gmail_messages g ON g.id = r.message_id
         WHERE lower(btrim(coalesce(g.mailbox, ''))) = 'bodyshop.techwheels@gmail.com'
           AND NOT coalesce(g.is_sent, false)
           AND public.normalize_insurance_claim_no(r.claim) = v_claim
           AND btrim(coalesce(g.from_address, '')) <> ''
           AND lower(btrim(g.from_address)) <> 'bodyshop.techwheels@gmail.com'
           AND NOT public.bodyshop_recovery_email_unsuitable(lower(btrim(g.from_address)))
         LIMIT 40;

      RETURN QUERY
        SELECT DISTINCT addr, 'gmail_claim_outbound'::text, 26::smallint
          FROM public.insurer_mail_readings r
          JOIN public.gmail_messages g ON g.id = r.message_id
          CROSS JOIN LATERAL (
            SELECT public._bodyshop_gmail_json_email(elem) AS addr
              FROM jsonb_array_elements(coalesce(g.to_addresses, '[]'::jsonb) || coalesce(g.cc_addresses, '[]'::jsonb)) elem
          ) expanded
         WHERE lower(btrim(coalesce(g.mailbox, ''))) = 'bodyshop.techwheels@gmail.com'
           AND coalesce(g.is_sent, false)
           AND public.normalize_insurance_claim_no(r.claim) = v_claim
           AND expanded.addr IS NOT NULL
           AND expanded.addr <> 'bodyshop.techwheels@gmail.com'
           AND NOT public.bodyshop_recovery_email_unsuitable(expanded.addr)
         LIMIT 60;
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_get(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  st public.bodyshop_insurance_recovery_state;
  setl record;
  v_recv numeric := 0;
  v_waiver numeric := 0;
  v_insurer_label text;
  v_from text := 'bodyshop.techwheels@gmail.com';
  v_claim text;
  v_age integer;
  v_inv_doc jsonb;
  v_suggest jsonb := '[]'::jsonb;
  v_hist jsonb := '[]'::jsonb;
  v_part jsonb;
BEGIN
  IF NOT public.bodyshop_recovery_email_may_send(p_card_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to send recovery email for this case.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  SELECT * INTO st FROM public.bodyshop_insurance_recovery_state WHERE repair_card_id = p_card_id;
  SELECT s.invoice_number, s.invoice_date, s.invoice_amount, s.do_amount, s.insurance_due_amount
    INTO setl FROM public.bodyshop_settlements s WHERE s.repair_card_id = p_card_id;
  SELECT coalesce(sum(l.amount), 0) INTO v_recv
    FROM public.bodyshop_settlement_lines l
   WHERE l.repair_card_id = p_card_id AND NOT l.is_reversed AND l.party = 'insurance' AND l.line_type = 'do_component';
  SELECT coalesce(sum(l.amount), 0) INTO v_waiver
    FROM public.bodyshop_settlement_lines l
   WHERE l.repair_card_id = p_card_id AND NOT l.is_reversed AND l.party = 'insurance' AND l.line_type = 'waiver';
  v_insurer_label := coalesce(nullif(btrim(k.insurance_company), ''), '—');
  IF setl.invoice_date IS NOT NULL THEN
    v_age := greatest(0, (timezone('Asia/Kolkata', now())::date - setl.invoice_date));
  END IF;
  v_claim := nullif(btrim(k.claim_intimation_no), '');
  SELECT coalesce(jsonb_agg(jsonb_build_object('email', r.email, 'source', r.source) ORDER BY r.priority, r.email), '[]'::jsonb)
    INTO v_suggest FROM public.bodyshop_recovery_email_suggest_recipients(p_card_id) r;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'status', e.status, 'to_emails', e.to_emails, 'cc_emails', e.cc_emails,
      'subject', e.subject, 'body_text', left(coalesce(e.body_text, ''), 4000),
      'attachments', e.attachments, 'error', e.error, 'sent_by', e.sent_by,
      'created_at', e.created_at, 'gmail_message_id', e.gmail_message_id
    ) ORDER BY e.created_at DESC), '[]'::jsonb)
    INTO v_hist
    FROM public.bodyshop_surveyor_emails e
   WHERE e.repair_card_id = p_card_id AND e.kind = 'insurance_recovery';
  SELECT jsonb_build_object(
      'storage_bucket', d.storage_bucket, 'storage_path', d.storage_path,
      'file_name', d.file_name, 'drive_file_id', d.drive_file_id, 'drive_url', d.drive_url)
    INTO v_inv_doc
    FROM public.bodyshop_repair_card_documents d
   WHERE d.repair_card_id = p_card_id AND d.doc_key = 'doc_invoice'
   LIMIT 1;
  v_part := jsonb_build_object(
    'reg_number', k.reg_number, 'insurance_company', v_insurer_label,
    'policy_number', nullif(btrim(k.insurance_policy_no), ''),
    'claim_number', v_claim,
    'invoice_number', setl.invoice_number,
    'invoice_date', setl.invoice_date,
    'insurance_receivable', setl.do_amount,
    'amount_received', round(v_recv::numeric, 2),
    'outstanding', greatest(0, coalesce(setl.insurance_due_amount, 0)),
    'waiver', round(v_waiver::numeric, 2),
    'ageing_days', v_age
  );
  RETURN jsonb_build_object(
    'ok', true,
    'from', v_from,
    'particulars', v_part,
    'suggested_recipients', v_suggest,
    'history', v_hist,
    'sent_count', coalesce(st.sent_count, 0),
    'last_sent_at', st.last_sent_at,
    'thread_message_id', st.recovery_thread_message_id,
    'seen_last_sent', st.last_sent_at,
    'invoice_document', coalesce(v_inv_doc, 'null'::jsonb),
    'attach_invoice_default', v_inv_doc IS NOT NULL
  );
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_start(
  p_card_id integer,
  p_seen_last_sent timestamptz DEFAULT NULL,
  p_preview_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE st public.bodyshop_insurance_recovery_state;
BEGIN
  IF NOT public.bodyshop_recovery_email_may_send(p_card_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to send recovery email for this case.');
  END IF;
  INSERT INTO public.bodyshop_insurance_recovery_state (repair_card_id) VALUES (p_card_id)
  ON CONFLICT (repair_card_id) DO NOTHING;
  SELECT * INTO st FROM public.bodyshop_insurance_recovery_state WHERE repair_card_id = p_card_id FOR UPDATE;
  IF st.sending_until IS NOT NULL AND st.sending_until > now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'A recovery email is already being sent for this case. Wait a minute and try again.');
  END IF;
  IF st.last_sent_at IS DISTINCT FROM p_seen_last_sent THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recovery email was just updated. Close the window and open it again.');
  END IF;
  UPDATE public.bodyshop_insurance_recovery_state
     SET sending_until = now() + interval '8 minutes', updated_at = now()
   WHERE repair_card_id = p_card_id;
  RETURN jsonb_build_object('ok', true, 'thread_message_id', st.recovery_thread_message_id);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_finish(
  p_card_id integer,
  p_user uuid,
  p_status text,
  p_to text[],
  p_cc text[],
  p_subject text,
  p_body_text text,
  p_body_html text DEFAULT NULL,
  p_attachments jsonb DEFAULT '[]'::jsonb,
  p_error text DEFAULT NULL,
  p_message_id text DEFAULT NULL,
  p_in_reply_to text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_log_status text;
  v_sent boolean;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('sent', 'failed', 'unsure') THEN
    RAISE EXCEPTION 'Invalid status %', p_status USING ERRCODE = '22023';
  END IF;
  v_sent := p_status = 'sent';
  v_log_status := CASE WHEN v_sent THEN 'sent' ELSE 'failed' END;
  INSERT INTO public.bodyshop_surveyor_emails (
    repair_card_id, kind, status, to_emails, cc_emails, subject, body_text, attachments, error, sent_by,
    gmail_message_id, gmail_in_reply_to)
  VALUES (
    p_card_id, 'insurance_recovery', v_log_status,
    p_to, coalesce(p_cc, '{}'), btrim(p_subject), left(coalesce(p_body_text, ''), 20000),
    coalesce(p_attachments, '[]'::jsonb),
    left(
      CASE
        WHEN p_status = 'unsure' THEN coalesce(p_error, 'Connection lost while sending. Check Gmail Sent before retrying.')
        ELSE p_error
      END,
      2000
    ),
    p_user,
    CASE WHEN v_sent THEN p_message_id ELSE NULL END,
    p_in_reply_to);
  INSERT INTO public.bodyshop_insurance_recovery_state (repair_card_id) VALUES (p_card_id)
  ON CONFLICT (repair_card_id) DO NOTHING;
  UPDATE public.bodyshop_insurance_recovery_state SET
    sending_until = NULL,
    sent_count = sent_count + CASE WHEN v_sent THEN 1 ELSE 0 END,
    last_sent_at = CASE WHEN v_sent THEN now() ELSE last_sent_at END,
    recovery_thread_message_id = CASE
      WHEN v_sent AND recovery_thread_message_id IS NULL AND p_message_id IS NOT NULL THEN p_message_id
      ELSE recovery_thread_message_id
    END,
    updated_at = now()
  WHERE repair_card_id = p_card_id;
  IF v_sent THEN
    INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
    VALUES (p_user, 'bodyshop_insurance_recovery_email_sent', 'bodyshop_repair_card', p_card_id::text,
      jsonb_build_object('to', p_to, 'cc', p_cc, 'message_id', p_message_id, 'in_reply_to', p_in_reply_to));
  END IF;
END $$;