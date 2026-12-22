-- DBL-0262 — Payment Inbox: payment_inbox_mail also returns the Gmail message id, which the edge function
-- payment-inbox-mail uses to show the full mail and its attachments. The Gmail link now opens the conversation.
-- Rollback: run payment_inbox_mail again from 20261222230000_payment_inbox_mail_and_file_detail_DBL_0261.sql.
BEGIN;

CREATE OR REPLACE FUNCTION public.payment_inbox_mail(p_event_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb; v_thread text; v_message text;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT jsonb_build_object(
    'event_id', e.id, 'subject', e.email_subject, 'insurer', e.insurer, 'claim_no', e.claim_raw, 'vehicle', e.vehicle,
    'mail_at', public._payment_inbox_mail_at(e.source_email_received_at, e.email_date_ist, e.gmail_references),
    'sender', btrim(substring(e.gmail_references from 'sender ([^|]+)')),
    'mail_url', public._payment_inbox_mail_url(e.gmail_references),
    'mailbox', replace(substring(public._payment_inbox_mail_url(e.gmail_references) from 'authuser=([^#&]+)'), '%40', '@'),
    'notes', (SELECT coalesce(jsonb_agg(btrim(x.t) ORDER BY x.n), '[]'::jsonb)
                FROM unnest(string_to_array(e.gmail_references, ' | ')) WITH ORDINALITY x(t, n)
               WHERE btrim(x.t) <> '' AND x.t !~ '^\s*(https?://|Attachments: )' AND x.t !~ '^\s*Gmail [0-9a-f]+; sender '),
    'attachments', CASE WHEN jsonb_typeof(e.payload #> '{extracted_payment,attachment_refs}') = 'array'
                        THEN e.payload #> '{extracted_payment,attachment_refs}' ELSE '[]'::jsonb END,
    'facts', CASE WHEN jsonb_typeof(e.payload #> '{extracted_payment,source_facts}') = 'object'
                  THEN e.payload #> '{extracted_payment,source_facts}'
                  ELSE jsonb_strip_nulls(jsonb_build_object('do_amount_inr', e.do_amount_inr, 'liability_amount_inr', e.liability_amount_inr,
                    'net_inr', coalesce(e.net_inr, e.net_advised_inr), 'gst_inr', e.gst_inr, 'tds_inr', e.tds_inr, 'utr', e.utr, 'payment_date', e.payment_date)) END)
    INTO v FROM public.insurance_recon_events e
   WHERE e.id = p_event_id AND e.event_type IN ('mailbox_evidence', 'insurance_do', 'payment_advisory');
  IF v IS NULL THEN RAISE EXCEPTION 'Mail not found' USING ERRCODE = 'P0002'; END IF;
  -- source_event_id is "thread:message:row" for a Gmail mail.
  SELECT substring(e.source_event_id from '^([0-9a-f]{16}):[0-9a-f]{16}(?::|$)'), substring(e.source_event_id from '^[0-9a-f]{16}:([0-9a-f]{16})(?::|$)')
    INTO v_thread, v_message FROM public.insurance_recon_events e WHERE e.id = p_event_id;
  v_message := coalesce(v_message, substring(v->>'mail_url' from '#all/([0-9a-f]{16})$'));
  -- Gmail's address opens a conversation by its thread id; a later mail's own id lands on the inbox.
  RETURN v || jsonb_build_object('message_id', v_message,
    'mail_url', CASE WHEN v_thread IS NULL THEN v->>'mail_url' ELSE regexp_replace(v->>'mail_url', '#all/[0-9a-f]+$', '#all/' || v_thread) END);
END $$;

COMMIT;
