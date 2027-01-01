-- DBL-0399: what the insurer confirms as paid in its reply is posted on the case by itself (owner's decision, 2027-01-01). Replaces the waiting for a person of DBL-0398.
-- Left for a person: a sender outside the insurer's own domain, more than is due, no DO amount, a payment that is already there or was undone.
-- Also new: one new UTR beside a total counts when the rest is exactly what is due; paid without a UTR counts when amount and date are given and the amount is exactly what is due.
-- Off switch: insurance_recon_settings.recovery_reply_post
CREATE OR REPLACE FUNCTION public.bodyshop_recovery_reply_finish(p_id bigint, p_found jsonb, p_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  r public.bodyshop_recovery_replies; k public.bodyshop_repair_cards; m public.gmail_messages; p record; e jsonb;
  v_outcome text := p_found->>'outcome'; v_insurer text; v_url text; v_why text; v_events bigint[] := '{}'; v_attention text; v_remark text;
  v_known jsonb := '[]'::jsonb; v_utrs text[]; v_new text[]; v_total numeric; v_rest numeric; v_net numeric; v_kind text; v_person boolean; v_note text; v_due numeric; v_bare boolean;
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
    SELECT coalesce(s.insurance_due_amount, 0) INTO v_due FROM public.bodyshop_settlements s WHERE s.repair_card_id = k.id;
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
      -- DBL-0399: or exactly what the insurer still owes on this case
      v_kind := CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_known) y WHERE abs((y->>'gst')::numeric - v_rest) <= 1.5) THEN 'gst' WHEN abs(v_rest - v_due) <= 1.5 THEN 'main' END;
      IF v_kind IS NULL THEN v_rest := NULL; END IF;
    END IF;
    FOR p IN SELECT x.value AS v, x.ordinality AS n FROM jsonb_array_elements(coalesce(p_found->'payments', '[]'::jsonb)) WITH ORDINALITY x LOOP
      CONTINUE WHEN r.from_insurer AND p.v->>'utr' IS NOT NULL AND p.v->>'utr' <> ALL (v_new);
      v_net := CASE WHEN v_total IS NULL THEN (p.v->>'net')::numeric ELSE v_rest END;
      IF v_total IS NULL THEN v_kind := p.v->>'kind'; END IF;
      -- DBL-0399: paid, without a UTR. Counts when amount and date are given and it is exactly what the insurer owes. The amount must stand in the insurer's own words, not in our quoted mail.
      v_bare := p.v->>'utr' IS NULL AND p.v->>'paid_on' IS NOT NULL AND v_due > 1 AND abs(v_net - v_due) <= 1.5 AND p_found->>'excerpt' !~* 'Greetings from Techwheels'
                AND replace(p_found->>'excerpt', ',', '') ~ ('(^|[^0-9.])' || replace(trim_scale(v_net)::text, '.', '\.') || '(\.0+)?($|[^0-9.]|\.($|[^0-9]))');
      -- Only UTR, amount and date that all stand in the mail text may be posted without a person.
      v_person := v_total IS NOT NULL OR (p.v->>'sure')::boolean IS NOT TRUE OR public.normalize_insurance_claim_no(k.claim_intimation_no) IS NULL;
      v_note := CASE WHEN v_total IS NOT NULL THEN 'The mail gives the total of ' || v_total || ' for all UTRs; the rest is already in the Payment Inbox'
                     WHEN p.v->>'basis' = 'file' THEN 'Read from the attached file' WHEN p.v->>'utr' IS NULL THEN 'The mail gives no UTR' WHEN p.v->>'paid_on' IS NULL THEN 'The mail gives no payment date' END;
      v_why := CASE
        WHEN NOT r.from_insurer THEN 'The sender is not at the insurance company'
        WHEN v_total IS NOT NULL AND v_net IS NULL THEN 'One amount for several UTRs: ' || v_total || '. Ask for the amount of each UTR'
        WHEN v_net IS NULL OR p.v->>'utr' IS NULL AND v_bare IS NOT TRUE THEN 'The UTR or the amount is missing'
        WHEN (p.v->>'sure')::boolean IS NOT TRUE AND p.v->>'basis' IS NULL AND v_bare IS NOT TRUE THEN 'UTR or amount could not be confirmed in the mail'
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
                   ELSE jsonb_build_object('net_paid_inr', v_net, 'gst_inr', p.v->'gst', 'tds_inr', p.v->'tds') END
              || jsonb_build_object('utr', p.v->>'utr', 'payment_date', p.v->>'paid_on'))))));
          v_events := v_events || (e->>'event_id')::bigint;
          IF v_person THEN v_why := 'In the Payment Inbox, not posted yet' || coalesce('. ' || v_note, ''); END IF;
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

ALTER TABLE public.bodyshop_recovery_replies ADD COLUMN IF NOT EXISTS post_checked_at timestamptz;
COMMENT ON COLUMN public.bodyshop_recovery_replies.post_checked_at IS 'DBL-0399: when the payments of this reply were posted on the case, or left for a person (see attention)';
INSERT INTO public.insurance_recon_settings (key, value) VALUES ('recovery_reply_post', 'on') ON CONFLICT (key) DO NOTHING;

-- Posts what the insurer confirms in its reply, on the case of that reply. Same lines as the 6 am run of the Payment Inbox; undo works there too.
CREATE OR REPLACE FUNCTION public.bodyshop_recovery_post_payments()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  r record; d record; s public.bodyshop_settlements; v_rows jsonb; v_why text; v_first text; v_ids bigint[]; v_sum numeric; v_done integer := 0; v_date date;
  c_actor CONSTANT text := 'recovery-reply@system';
BEGIN
  IF (SELECT x.value FROM public.insurance_recon_settings x WHERE x.key = 'recovery_reply_post') IS DISTINCT FROM 'on' THEN RETURN 0; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_recovery_replies WHERE status = 'done' AND outcome = 'paid' AND from_insurer AND post_checked_at IS NULL AND cardinality(event_ids) > 0) THEN RETURN 0; END IF;
  PERFORM set_config('bodyshop.insurance_recon_defer', '1', true);
  FOR r IN SELECT q.* FROM public.bodyshop_recovery_replies q
            WHERE q.status = 'done' AND q.outcome = 'paid' AND q.from_insurer AND q.post_checked_at IS NULL AND cardinality(q.event_ids) > 0
            ORDER BY q.received_at, q.id LIMIT 10 FOR UPDATE SKIP LOCKED LOOP
    PERFORM pg_advisory_xact_lock(883421, r.repair_card_id);
    v_first := NULL; v_sum := 0;
    -- read under the lock: a person can post at the same moment
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.event_id), '[]'::jsonb) INTO v_rows FROM public._payment_inbox_disbursement_rows() x WHERE x.event_id = ANY (r.event_ids);
    FOR d IN SELECT * FROM jsonb_to_recordset(v_rows) AS x(event_id bigint, pay_key text, state text, card_id integer, utr text, paid_on date, mail_at timestamptz,
                                                           main_part numeric, gst_part numeric, tds_part numeric, posted_amount numeric) LOOP
      CONTINUE WHEN d.state = 'posted';
      SELECT * INTO s FROM public.bodyshop_settlements x WHERE x.repair_card_id = r.repair_card_id;
      v_date := coalesce(d.paid_on, (d.mail_at AT TIME ZONE 'Asia/Kolkata')::date);
      v_why := CASE
        WHEN d.state NOT IN ('not_posted', 'no_file') OR coalesce(d.posted_amount, 0) > 0 THEN 'The case already has a payment like this'
        WHEN d.card_id IS NOT NULL AND d.card_id <> r.repair_card_id THEN 'The Payment Inbox has this payment on another car'
        WHEN EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions a WHERE a.undone_at IS NOT NULL AND (a.pay_key = d.pay_key OR a.event_id = d.event_id)) THEN 'A person has undone this payment'
        WHEN s.do_amount IS NULL THEN 'The case has no DO amount'
        WHEN d.main_part + d.gst_part + d.tds_part > coalesce(s.insurance_due_amount, 0) + 10 THEN 'The payment is more than the ₹' || coalesce(s.insurance_due_amount, 0) || ' that is due'
        WHEN EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
                      AND (length(d.utr) >= 8 AND position(d.utr in upper(regexp_replace(coalesce(l.reference, ''), '[^0-9A-Za-z]', '', 'g'))) > 0
                           OR l.repair_card_id = r.repair_card_id AND (l.component = 'MAIN' AND d.main_part > 0 AND abs(l.amount - d.main_part) <= 1 OR l.component = 'GST' AND d.gst_part > 0 AND abs(l.amount - d.gst_part) <= 1)))
          THEN 'The same UTR or amount is already on a file' END;
      IF v_why IS NULL THEN
        BEGIN
          PERFORM public._bodyshop_ensure_settlement(r.repair_card_id);
          WITH i AS (
            INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, txn_date, reference, remarks, actor_email)
            SELECT s.id, r.repair_card_id, 'insurance', 'do_component', c.component, round(c.amount, 2), v_date, d.utr,
                   'Payment Inbox · Insurer''s mail reply' || CASE WHEN d.paid_on IS NULL THEN '. No payment date in the mail: date of the mail' ELSE '' END, c_actor
              FROM (VALUES (1, 'MAIN', d.main_part), (2, 'GST', d.gst_part), (3, 'TDS', d.tds_part)) c(n, component, amount) WHERE c.amount > 0 ORDER BY c.n
            RETURNING id) SELECT array_agg(id ORDER BY id) INTO v_ids FROM i;
          IF v_ids IS NULL THEN RAISE EXCEPTION 'nothing to post'; END IF;
          UPDATE public.bodyshop_settlements SET do_not_received = false, updated_by = c_actor WHERE id = s.id;
          PERFORM public.recalc_bodyshop_settlement(s.id);
          INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, line_ids, main_amount, gst_amount, tds_amount, note, created_by)
          VALUES (d.pay_key, d.event_id, 'posted', r.repair_card_id, v_ids, d.main_part, d.gst_part, d.tds_part, 'The insurer confirms the payment in its mail reply', 'Automatic (mail reply)');
          v_done := v_done + 1; v_sum := v_sum + d.main_part + d.gst_part + d.tds_part;
        EXCEPTION WHEN others THEN
          IF SQLSTATE IN ('57014', '55P03', '40P01') THEN RAISE; END IF;
          v_why := 'Could not be posted: ' || left(SQLERRM, 150);
        END;
      END IF;
      v_first := coalesce(v_first, v_why);
    END LOOP;
    UPDATE public.bodyshop_recovery_replies SET post_checked_at = now(), attention = CASE WHEN v_first IS NOT NULL THEN 'In the Payment Inbox, for a person to post. ' || v_first WHEN attention NOT LIKE 'In the Payment Inbox%' THEN attention END,
           summary = left(CASE WHEN v_sum > 0 THEN 'Posted on the card: ₹' || v_sum || '. ' ELSE '' END || coalesce(summary, ''), 500) WHERE id = r.id;
  END LOOP;
  RETURN v_done;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_recovery_worker_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  BEGIN  -- DBL-0399; posting must not stop the mails
    PERFORM public.bodyshop_recovery_post_payments();
  EXCEPTION WHEN others THEN RAISE WARNING 'bodyshop_recovery_post_payments: %', SQLERRM;
  END;
  IF NOT (EXISTS (SELECT 1 FROM public.bodyshop_recovery_mail_queue WHERE status = 'sending' AND taken_at < now() - interval '10 minutes')
          OR EXISTS (SELECT 1 FROM public.bodyshop_recovery_mail_queue WHERE status = 'waiting') AND public._bodyshop_recovery_mails_left() > 0
          -- new mails arrive every 5 minutes
          OR extract(minute FROM now())::integer % 5 = 4
             AND (EXISTS (SELECT 1 FROM public.bodyshop_recovery_replies WHERE status = 'waiting') OR EXISTS (SELECT 1 FROM public.bodyshop_recovery_reply_new()))) THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN RETURN; END IF;
  PERFORM net.http_post(url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/bodyshop-recovery-worker',
    headers := jsonb_build_object('Content-Type', 'application/json'), body := '{}'::jsonb, timeout_milliseconds := 120000);
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_recovery_post_payments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_recovery_post_payments() TO service_role;
