-- Rollback of DBL-0398. Payments already in the Payment Inbox stay. Run the function of DBL-0396 again and take the guard out.
-- Afterwards dateless payments that wait for a person could be posted by the 6 am run: look at them first.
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
            'source_event_id', m.gmail_thread_id || ':' || m.gmail_message_id || ':recovery_reply_' || p.n, 'source_system', 'manual',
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
REVOKE ALL ON FUNCTION public.bodyshop_recovery_reply_finish(bigint, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_recovery_reply_finish(bigint, jsonb, text) TO service_role;

DO $do$
DECLARE d text := pg_get_functiondef('public._payment_inbox_clear_matches(boolean)'::regprocedure);
  a text := $a$OR one.paid_on IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.insurance_recon_events e WHERE e.id = one.event_id AND e.payload->>'needs_person' = 'true') AND one.mains <= 1$a$; b text := $b$OR one.paid_on IS NOT NULL AND one.mains <= 1$b$;
BEGIN
  IF position(b in d) > 0 THEN RETURN; END IF;
  IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'The clear match function is not the expected one'; END IF;
  EXECUTE replace(d, a, b);
END $do$;
