-- DBL-0342: Bodyshop Recovery — insurance payment follow-up email from bodyshop.techwheels@gmail.com.
-- Reuses bodyshop_surveyor_emails (kind insurance_recovery) + Gmail edge function (same SMTP as claim intimation).
-- Rollback: supabase/sql_checks/rollback/bodyshop_recovery_insurance_email_rollback_DBL_0342.sql

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.bodyshop_surveyor_emails DROP CONSTRAINT IF EXISTS bodyshop_surveyor_emails_kind_check;
ALTER TABLE public.bodyshop_surveyor_emails ADD CONSTRAINT bodyshop_surveyor_emails_kind_check
  CHECK (kind IN ('reinspection', 'invoice_do', 'claim_intimation', 'insurance_recovery'));

ALTER TABLE public.bodyshop_surveyor_emails
  ADD COLUMN IF NOT EXISTS gmail_message_id text,
  ADD COLUMN IF NOT EXISTS gmail_in_reply_to text;

COMMENT ON COLUMN public.bodyshop_surveyor_emails.gmail_message_id IS
  'SMTP Message-ID of a sent recovery / Gmail mail row. DBL-0342.';
COMMENT ON COLUMN public.bodyshop_surveyor_emails.gmail_in_reply_to IS
  'Message-ID this mail replied to (recovery thread anchor). DBL-0342.';

CREATE TABLE IF NOT EXISTS public.bodyshop_insurance_recovery_state (
  repair_card_id integer PRIMARY KEY REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  recovery_thread_message_id text,
  sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  last_sent_at timestamptz,
  sending_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.bodyshop_insurance_recovery_state IS
  'Per-case insurance recovery follow-up thread anchor and send lock. DBL-0342.';

ALTER TABLE public.bodyshop_insurance_recovery_state ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bodyshop_insurance_recovery_state_select ON public.bodyshop_insurance_recovery_state;
CREATE POLICY bodyshop_insurance_recovery_state_select ON public.bodyshop_insurance_recovery_state FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
REVOKE ALL ON public.bodyshop_insurance_recovery_state FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bodyshop_insurance_recovery_state TO authenticated;
GRANT ALL ON public.bodyshop_insurance_recovery_state TO service_role;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_may_act(p_card_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(
    public.is_admin()
      OR public.has_module_modify('bodyshop_recovery')
      OR public.has_module_view('bodyshop_recovery')
      OR public.has_module_modify('accounts'),
    false
  )
  AND EXISTS (
    SELECT 1 FROM public.bodyshop_repair_cards c
     WHERE c.id = p_card_id AND coalesce(c.overall_status, 'active') <> 'cancelled'
  );
$$;
REVOKE ALL ON FUNCTION public.bodyshop_recovery_email_may_act(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_recovery_email_may_act(integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_unsuitable(p_email text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT coalesce(
    lower(btrim(coalesce(p_email, ''))) ~* '^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer-daemon|postmaster|bounce|notifications?|automated|robot)'
    OR lower(btrim(coalesce(p_email, ''))) ~ '@(facebook|twitter|linkedin)mail\.',
    false
  );
$$;

CREATE OR REPLACE FUNCTION public._bodyshop_recovery_email_extract_addr(p_piece text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE
    WHEN btrim(coalesce(p_piece, '')) ~* '^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$'
      THEN lower(btrim(p_piece))
    WHEN btrim(coalesce(p_piece, '')) ~* '<[^>]+@[^>]+>'
      THEN lower(btrim(substring(btrim(p_piece) from '<([^>]+)>')))
    ELSE NULL
  END;
$$;

-- Recipients for one case only. Sources are ranked; unsuitable addresses filtered out.
CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_suggest_recipients(p_card_id integer)
RETURNS TABLE (email text, source text, priority smallint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_claim text;
  v_insurer_id integer;
  v_master text;
BEGIN
  IF NOT public.bodyshop_recovery_email_may_act(p_card_id) THEN RETURN; END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN; END IF;
  v_claim := public.normalize_insurance_claim_no(k.claim_intimation_no);
  v_insurer_id := public.resolve_settings_insurance_company_id(k.insurance_company);
  SELECT nullif(btrim(s.claim_email), '') INTO v_master FROM public.settings_insurance_companies s WHERE s.id = v_insurer_id;

  IF v_master IS NOT NULL THEN
    RETURN QUERY
      SELECT DISTINCT u.addr, 'insurer_master'::text, 10::smallint
        FROM unnest(public.bodyshop_mail_list(v_master)) AS u(addr)
       WHERE u.addr IS NOT NULL AND NOT public.bodyshop_recovery_email_unsuitable(u.addr);
  END IF;

  -- Same-case outbound history (invoice / intimation), not other cases.
  RETURN QUERY
    SELECT DISTINCT lower(btrim(x)) AS email, 'case_outbound'::text, 20::smallint
      FROM public.bodyshop_surveyor_emails e
      CROSS JOIN LATERAL unnest(e.to_emails || e.cc_emails) x
     WHERE e.repair_card_id = p_card_id AND e.status = 'sent'
       AND e.kind IN ('invoice_do', 'claim_intimation', 'insurance_recovery')
       AND NOT public.bodyshop_recovery_email_unsuitable(lower(btrim(x)));

  -- Claim-scoped mail recon correspondence (incoming insurer senders + prior outgoing hints in references).
  IF v_claim IS NOT NULL AND v_claim <> '' THEN
    RETURN QUERY
      SELECT DISTINCT public._bodyshop_recovery_email_extract_addr(
               btrim(substring(e.gmail_references FROM 'sender \(([^)]+)\)'))), 'claim_correspondence'::text, 30::smallint
        FROM public.insurance_recon_events e
       WHERE e.effective_status = 'active' AND e.claim_norm = v_claim
         AND btrim(coalesce(e.gmail_references, '')) <> ''
         AND public._bodyshop_recovery_email_extract_addr(btrim(substring(e.gmail_references FROM 'sender \(([^)]+)\)'))) IS NOT NULL
         AND NOT public.bodyshop_recovery_email_unsuitable(public._bodyshop_recovery_email_extract_addr(
               btrim(substring(e.gmail_references FROM 'sender \(([^)]+)\)'))))
       LIMIT 40;
  END IF;

  -- Production gmail_messages (schema not in repo): when present, use claim_norm + mailbox match only.
  IF to_regclass('public.gmail_messages') IS NOT NULL AND v_claim IS NOT NULL AND v_claim <> '' THEN
    BEGIN
      RETURN QUERY EXECUTE $q$
        SELECT DISTINCT lower(btrim(g.to_addr))::text, 'gmail_history'::text, 25::smallint
          FROM public.gmail_messages g
         WHERE lower(coalesce(g.mailbox, '')) = 'bodyshop.techwheels@gmail.com'
           AND coalesce(g.direction, 'outbound') IN ('outbound', 'sent')
           AND public.normalize_insurance_claim_no(g.claim_number) = $1
           AND g.to_addr IS NOT NULL AND btrim(g.to_addr) <> ''
           AND NOT public.bodyshop_recovery_email_unsuitable(lower(btrim(g.to_addr)))
         UNION
        SELECT DISTINCT lower(btrim(g.from_addr))::text, 'gmail_inbound'::text, 35::smallint
          FROM public.gmail_messages g
         WHERE lower(coalesce(g.mailbox, '')) = 'bodyshop.techwheels@gmail.com'
           AND coalesce(g.direction, 'inbound') IN ('inbound', 'received')
           AND public.normalize_insurance_claim_no(g.claim_number) = $1
           AND g.from_addr IS NOT NULL AND btrim(g.from_addr) <> ''
           AND NOT public.bodyshop_recovery_email_unsuitable(lower(btrim(g.from_addr)))
         LIMIT 60
      $q$ USING v_claim;
    EXCEPTION WHEN undefined_column OR undefined_table THEN
      NULL;
    END;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_recovery_email_suggest_recipients(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_recovery_email_suggest_recipients(integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_summaries(p_card_ids integer[])
RETURNS TABLE (repair_card_id integer, sent_count integer, last_sent_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT s.repair_card_id,
         coalesce(s.sent_count, 0),
         s.last_sent_at
    FROM public.bodyshop_insurance_recovery_state s
   WHERE s.repair_card_id = ANY (coalesce(p_card_ids, '{}'))
     AND public.bodyshop_recovery_email_may_act(s.repair_card_id);
$$;
REVOKE ALL ON FUNCTION public.bodyshop_recovery_email_summaries(integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_recovery_email_summaries(integer[]) TO authenticated;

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
  IF NOT public.bodyshop_recovery_email_may_act(p_card_id) THEN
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
REVOKE ALL ON FUNCTION public.bodyshop_recovery_email_get(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_recovery_email_get(integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_email_start(
  p_card_id integer,
  p_seen_last_sent timestamptz DEFAULT NULL,
  p_preview_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE st public.bodyshop_insurance_recovery_state;
BEGIN
  IF NOT public.bodyshop_recovery_email_may_act(p_card_id) THEN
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
REVOKE ALL ON FUNCTION public.bodyshop_recovery_email_start(integer, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_recovery_email_start(integer, timestamptz, text) TO authenticated;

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
DECLARE v_sent boolean;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('sent', 'failed', 'unsure') THEN
    RAISE EXCEPTION 'Invalid status %', p_status USING ERRCODE = '22023';
  END IF;
  v_sent := p_status = 'sent';
  INSERT INTO public.bodyshop_surveyor_emails (
    repair_card_id, kind, status, to_emails, cc_emails, subject, body_text, attachments, error, sent_by,
    gmail_message_id, gmail_in_reply_to)
  VALUES (
    p_card_id, 'insurance_recovery', CASE WHEN v_sent THEN 'sent' ELSE 'failed' END,
    p_to, coalesce(p_cc, '{}'), btrim(p_subject), left(coalesce(p_body_text, ''), 20000),
    coalesce(p_attachments, '[]'::jsonb), left(p_error, 2000), p_user,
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
REVOKE ALL ON FUNCTION public.bodyshop_recovery_email_finish(integer, uuid, text, text[], text[], text, text, text, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_recovery_email_finish(integer, uuid, text, text[], text[], text, text, text, jsonb, text, text, text) TO service_role;