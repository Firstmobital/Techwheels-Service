-- Rollback of DBL-0399: functions of DBL-0398 and DBL-0396 again. Posted payments stay; undo them in the Payment Inbox.
CREATE OR REPLACE FUNCTION public.bodyshop_recovery_reply_finish(p_id bigint, p_found jsonb, p_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  r public.bodyshop_recovery_replies; k public.bodyshop_repair_cards; m public.gmail_messages; p record; e jsonb;
  v_outcome text := p_found->>'outcome'; v_insurer text; v_url text; v_why text; v_events bigint[] := '{}'; v_attention text; v_remark text;
  v_known jsonb := '[]'::jsonb; v_utrs text[]; v_new text[]; v_total numeric; v_rest numeric; v_net numeric; v_kind text; v_person boolean; v_note text;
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
    -- DBL-0398: what the Payment Inbox already has for these UTRs. A payment there is never added a second time.
    SELECT coalesce(array_agg(DISTINCT x->>'utr'), '{}'), CASE WHEN count(DISTINCT x->>'utr') > 1 AND count(DISTINCT x->>'net') = 1 THEN max((x->>'net')::numeric) END
      INTO v_utrs, v_total FROM jsonb_array_elements(coalesce(p_found->'payments', '[]'::jsonb)) x WHERE x->>'utr' IS NOT NULL;
    IF r.from_insurer AND cardinality(v_utrs) > 0 THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object('utr', d.utr, 'card', d.card_id, 'net', d.net_amount, 'gst', d.gst_amount, 'tds', d.tds_amount)), '[]'::jsonb)
        INTO v_known FROM public._payment_inbox_disbursement_rows() d WHERE d.utr = ANY (v_utrs);
    END IF;
    SELECT coalesce(array_agg(u), '{}') INTO v_new FROM unnest(v_utrs) u WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_known) y WHERE y->>'utr' = u);
    -- One amount beside several UTRs is the total of the claim. What is left for the one new UTR counts only when it is exactly the GST of a payment we know.
    IF v_total IS NOT NULL AND cardinality(v_new) = 1 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_known) y WHERE (y->>'card')::integer IS DISTINCT FROM k.id) THEN
      SELECT v_total - sum(coalesce((y->>'net')::numeric, 0) + coalesce((y->>'tds')::numeric, 0)) INTO v_rest FROM jsonb_array_elements(v_known) y;
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_known) y WHERE abs((y->>'gst')::numeric - v_rest) <= 1.5) THEN v_rest := NULL; END IF;
    END IF;
    FOR p IN SELECT x.value AS v, x.ordinality AS n FROM jsonb_array_elements(coalesce(p_found->'payments', '[]'::jsonb)) WITH ORDINALITY x LOOP
      CONTINUE WHEN r.from_insurer AND p.v->>'utr' IS NOT NULL AND p.v->>'utr' <> ALL (v_new);
      v_net := CASE WHEN v_total IS NULL THEN (p.v->>'net')::numeric ELSE v_rest END;
      v_kind := CASE WHEN v_total IS NULL THEN p.v->>'kind' ELSE 'gst' END;
      -- Only UTR, amount and date that all stand in the mail text may be posted without a person.
      v_person := v_total IS NOT NULL OR (p.v->>'sure')::boolean IS NOT TRUE OR public.normalize_insurance_claim_no(k.claim_intimation_no) IS NULL;
      v_note := CASE WHEN v_total IS NOT NULL THEN 'GST: the mail gives the total of ' || v_total || ' for all UTRs; the rest is already in the Payment Inbox'
                     WHEN p.v->>'basis' = 'file' THEN 'Read from the attached file' WHEN p.v->>'paid_on' IS NULL THEN 'The mail gives no payment date' END;
      v_why := CASE
        WHEN NOT r.from_insurer THEN 'The sender is not at the insurance company'
        WHEN v_total IS NOT NULL AND v_net IS NULL THEN 'One amount for several UTRs: ' || v_total || '. Ask for the amount of each UTR'
        WHEN p.v->>'utr' IS NULL OR v_net IS NULL THEN 'The UTR or the amount is missing'
        WHEN (p.v->>'sure')::boolean IS NOT TRUE AND p.v->>'basis' IS NULL THEN 'UTR or amount could not be confirmed in the mail'
        WHEN (p.v->>'paid_on')::date > v_today OR (p.v->>'paid_on')::date < v_today - 730 THEN 'The payment date looks wrong'
        WHEN v_insurer IS NULL OR coalesce(public.normalize_insurance_claim_no(k.claim_intimation_no), nullif(btrim(k.reg_number), '')) IS NULL THEN 'The case has no insurer, or no claim and car number' END;
      IF v_why IS NULL THEN
        BEGIN
          e := public.ingest_insurance_recon_event(jsonb_strip_nulls(jsonb_build_object(
            'source_event_id', m.gmail_thread_id || ':' || m.gmail_message_id || ':recovery_reply_' || p.n, 'source_system', 'manual',
            'event_type', 'mailbox_evidence', 'evidence_type', 'insurer_payment_advice', 'insurer', v_insurer, 'claim_raw', k.claim_intimation_no, 'vehicle', k.reg_number,
            'email_subject', m.subject, 'source_email_received_at', m.received_at, 'email_date_ist', to_char(m.received_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'),
            'needs_person', CASE WHEN v_person THEN true END, 'payment_notes', v_note,
            'gmail_references', v_url || ' | Gmail ' || m.gmail_message_id || '; sender ' || m.from_address || ' | Reply to our payment reminder',
            'extracted_payment', jsonb_build_object('parse_status', 'parsed', 'source_facts', jsonb_strip_nulls(
              CASE WHEN v_kind = 'gst' THEN jsonb_build_object('gst_inr', v_net)
                   ELSE jsonb_build_object('net_paid_inr', p.v->'net', 'gst_inr', p.v->'gst', 'tds_inr', p.v->'tds') END
              || jsonb_build_object('utr', p.v->>'utr', 'payment_date', p.v->>'paid_on'))))));
          v_events := v_events || (e->>'event_id')::bigint;
          IF v_person THEN v_why := 'In the Payment Inbox: a person must check it and post it' || coalesce('. ' || v_note, ''); END IF;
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
DROP FUNCTION IF EXISTS public.bodyshop_recovery_post_payments();
DELETE FROM public.insurance_recon_settings WHERE key = 'recovery_reply_post';
ALTER TABLE public.bodyshop_recovery_replies DROP COLUMN IF EXISTS post_checked_at;
