-- DBL-0384: Payment Inbox reads forwarded mails better, and old files without a DO mail get their DO from the payments.
--  1. A forwarded mail carries the date of the insurer's own mail, not the day it was forwarded.
--  2. A mail with several delivery orders is read claim by claim. Before it showed one row without a claim no.
--  3. A DO mail without a car no. takes it from another mail of the same claim, when all of those name one car.
--  4. Owner decision 2026-12-31: on DBL-0383 files without a DO mail the amount paid (with TDS and GST) is the DO.
--     Left out: files where the inbox has only the GST payment, or where the separate GST payment of Tata AIG is not there.

CREATE OR REPLACE FUNCTION public._payment_inbox_forward_date(p_refs text, p_payload jsonb)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE v_line text; v_day text;
BEGIN
  -- The first "Date:" or "Sent:" line of the forwarded text, with the month as a word.
  SELECT substring(translate(g.body_text, chr(8239) || chr(160), '  ') from '(?:^|\n)[ >*]*(?:Date|Sent):[ *]*([^\n]+)') INTO v_line
    FROM public.gmail_messages g WHERE g.gmail_message_id = substring(p_refs from '#all/([0-9a-f]{16})') LIMIT 1;
  v_line := replace(v_line, ' at ', ' ');
  v_line := substring(v_line from '([A-Z][a-z]{2,8} [0-9]{1,2}, 20[0-9]{2} [0-9]{1,2}:[0-9]{2} [AP]M)');
  IF v_line IS NOT NULL THEN RETURN v_line::timestamp AT TIME ZONE 'Asia/Kolkata'; END IF;
  -- Older mails: the date that the mail reader noted.
  SELECT min(left(f.value, 10)) INTO v_day
    FROM jsonb_each_text(CASE WHEN jsonb_typeof(p_payload #> '{extracted_payment,source_facts}') = 'object'
                              THEN p_payload #> '{extracted_payment,source_facts}' ELSE '{}'::jsonb END) f
   WHERE f.key ~ '^(original|quoted|forwarded_original)_.*date' AND f.key !~ 'transfer' AND f.value ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}';
  RETURN v_day::timestamp AT TIME ZONE 'Asia/Kolkata';
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION public._payment_inbox_sent_at(p_subject text, p_payload jsonb, p_received timestamptz, p_day date, p_refs text)
RETURNS timestamptz LANGUAGE sql STABLE AS $fn$
  SELECT CASE WHEN p_subject ~* '^\s*fwd?\s*:'
              THEN least(public._payment_inbox_forward_date(p_refs, p_payload), public._payment_inbox_mail_at(p_received, p_day, p_refs))
              ELSE public._payment_inbox_mail_at(p_received, p_day, p_refs) END
$fn$;

REVOKE ALL ON FUNCTION public._payment_inbox_forward_date(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._payment_inbox_sent_at(text, jsonb, timestamptz, date, text) FROM PUBLIC, anon, authenticated;

DO $do$
DECLARE f text; d text; v_old text; v_new text;
BEGIN
  FOREACH f IN ARRAY ARRAY['_payment_inbox_do_rows()', '_payment_inbox_disbursement_rows(boolean)', '_payment_inbox_clear_matches(boolean)', 'payment_inbox_file_do_mail(integer)'] LOOP
    d := pg_get_functiondef(('public.' || f)::regprocedure);
    v_new := regexp_replace(d, 'public\._payment_inbox_mail_at\((e|ev)\.source_email_received_at, (?:e|ev)\.email_date_ist, (?:e|ev)\.gmail_references\)',
                            'public._payment_inbox_sent_at(\1.email_subject, \1.payload, \1.source_email_received_at, \1.email_date_ist, \1.gmail_references)', 'g');
    IF v_new = d THEN RAISE EXCEPTION '% was not changed', f; END IF;
    EXECUTE v_new;
  END LOOP;

  d := pg_get_functiondef('public._payment_inbox_do_rows()'::regprocedure);
  v_old := '  ), keyed AS (' || chr(10) || '    SELECT ev.*, coalesce(';
  v_new := $x$  ), ev AS MATERIALIZED (
    SELECT * FROM mails m WHERE NOT (m.claim_norm IS NULL AND m.reg_norm = '' AND EXISTS (SELECT 1 FROM parts p WHERE p.id = m.id))
    UNION ALL
    -- DBL-0384: one mail with several delivery orders, one row for each
    SELECT m.id, m.event_type, m.insurer || '|' || p.claim_norm, m.insurer, p.claim_raw, p.claim_norm, p.vehicle, m.email_subject,
           public.insurance_recon_reg_norm_for_card_link(p.vehicle), m.source_event_id, m.gmail_references, m.sent_at, m.mail_at, p.amount, 1, m.et
      FROM mails m JOIN parts p ON p.id = m.id WHERE m.claim_norm IS NULL AND m.reg_norm = ''
  ), claim_cars AS MATERIALIZED (
    -- DBL-0384: the car no. of a claim, when all mails of that claim name the same car
    SELECT x.claim_norm, min(x.reg) AS reg
      FROM (SELECT e.claim_norm, public.insurance_recon_reg_norm_for_card_link(e.vehicle) AS reg FROM public.insurance_recon_events e
             WHERE e.effective_status = 'active' AND e.claim_norm IS NOT NULL AND e.vehicle ~ '[0-9]') x
     WHERE x.reg <> '' GROUP BY 1 HAVING count(DISTINCT x.reg) = 1
  ), keyed AS (
    SELECT ev.*, coalesce($x$;
  IF position(v_old in d) = 0 THEN RAISE EXCEPTION 'keyed not found'; END IF;
  d := replace(d, v_old, v_new);
  v_old := '  WITH ev AS MATERIALIZED (';
  IF position(v_old in d) = 0 THEN RAISE EXCEPTION 'ev not found'; END IF;
  d := replace(d, v_old, $x$  WITH parts AS MATERIALIZED (
    SELECT e.id, r.value->>'claim_raw' AS claim_raw, public.normalize_insurance_claim_no(r.value->>'claim_raw') AS claim_norm,
           CASE WHEN r.value->>'source_registration' ~ '[0-9]' THEN r.value->>'source_registration' END AS vehicle,
           CASE WHEN r.value->>'final_liability_raw' ~ '^[0-9]+(\.[0-9]+)?$' THEN round((r.value->>'final_liability_raw')::numeric, 2) END AS amount
      FROM public.insurance_recon_events e
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.payload #> '{extracted_payment,source_document_rows}') = 'array'
                                                   THEN e.payload #> '{extracted_payment,source_document_rows}' ELSE '[]'::jsonb END) r
     WHERE e.effective_status = 'active' AND e.event_type = 'mailbox_evidence' AND e.claim_norm IS NULL
       AND lower(coalesce(e.evidence_type, '')) ~ '(delivery.?order|insurance_do)'
       AND jsonb_typeof(r.value) = 'object' AND length(public.normalize_insurance_claim_no(r.value->>'claim_raw')) >= 8
  ), mails AS MATERIALIZED ($x$);
  v_old := '           max(nullif(reg_norm, '''')) OVER (PARTITION BY k) AS any_reg, max(vehicle) OVER (PARTITION BY k) AS any_vehicle' || chr(10) || '      FROM keyed' || chr(10);
  IF position(v_old in d) = 0 THEN RAISE EXCEPTION 'best not found'; END IF;
  d := replace(d, v_old, $x$           coalesce(max(nullif(reg_norm, '')) OVER (PARTITION BY k), cc.reg) AS any_reg,
           coalesce(max(nullif(vehicle, 'NEW')) OVER (PARTITION BY k), cc.reg) AS any_vehicle
      FROM keyed LEFT JOIN claim_cars cc ON cc.claim_norm = keyed.claim_norm
$x$);
  d := replace(d, 'max(claim_raw) OVER (PARTITION BY k) AS any_claim, max(claim_norm) OVER', 'max(claim_raw) OVER (PARTITION BY k) AS any_claim, max(keyed.claim_norm) OVER');
  EXECUTE d;
END $do$;

ALTER TABLE public.bodyshop_old_job_files ADD COLUMN IF NOT EXISTS do_from_payments boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.bodyshop_old_job_files.do_from_payments IS 'DBL-0384: no DO mail; do_amount is what the insurer paid, with TDS and GST.';

DO $do$
DECLARE x record; v_set bigint;
BEGIN
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  PERFORM set_config('bodyshop.insurance_recon_defer', '1', true);
  PERFORM set_config('bodyshop.stage_reconcile_active', '1', true);
  FOR x IN
    WITH p AS MATERIALIZED (
      SELECT * FROM public._payment_inbox_disbursement_rows(true) r WHERE NOT r.is_batch AND r.card_id IS NOT NULL
    ), f AS (
      SELECT o.id, o.repair_card_id, o.claim_no, o.insurer, o.bill_amount,
             max(p.net_amount) AS net, count(DISTINCT round(p.net_amount / 5)) AS mains, coalesce(max(p.tds_amount) FILTER (WHERE p.net_amount IS NOT NULL), 0) AS tds,
             -- a main payment that names its GST already has it in the amount
             CASE WHEN bool_or(p.net_amount IS NOT NULL AND coalesce(p.gst_amount, 0) > 0) THEN 0 ELSE
               coalesce((SELECT sum(g.amt) FROM (SELECT DISTINCT q.gst_amount AS amt FROM p q WHERE q.card_id = o.repair_card_id AND q.net_amount IS NULL) g), 0) END AS gst_later,
             bool_or(p.net_amount IS NOT NULL AND coalesce(p.gst_amount, 0) > 0) AS gst_named
        FROM public.bodyshop_old_job_files o JOIN public.bodyshop_settlements s ON s.repair_card_id = o.repair_card_id JOIN p ON p.card_id = o.repair_card_id
       WHERE o.undone_at IS NULL AND o.do_amount IS NULL AND s.do_amount IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = o.repair_card_id AND l.party = 'insurance' AND NOT l.is_reversed)
       GROUP BY o.id)
    SELECT f.*, round(f.net + f.tds + f.gst_later, 2) AS amount FROM f
     WHERE f.net > 0 AND f.mains = 1 AND NOT (f.insurer ~* 'tata' AND f.gst_later = 0 AND NOT f.gst_named)
       AND f.net + f.tds + f.gst_later BETWEEN f.bill_amount * 0.5 AND f.bill_amount * 1.02
     ORDER BY f.id
  LOOP
    v_set := public._bodyshop_ensure_settlement(x.repair_card_id);
    UPDATE public.bodyshop_settlements
       SET do_amount = x.amount, do_status = 'received', do_reference = x.claim_no || ' (no DO mail: DO = amount paid)',
           updated_by = 'old-job-import@system', updated_at = now() WHERE id = v_set;
    PERFORM public.recalc_bodyshop_settlement(v_set);
    UPDATE public.bodyshop_old_job_files SET do_amount = x.amount, do_from_payments = true WHERE id = x.id;
  END LOOP;
  -- a DO mail that names only the car, with the same amount: then it is a normal DO
  FOR x IN SELECT o.id, o.repair_card_id, o.claim_no FROM public.bodyshop_old_job_files o JOIN public._payment_inbox_do_rows() d ON d.card_id = o.repair_card_id
            WHERE o.do_from_payments AND abs(d.amount - o.do_amount) <= 1 LOOP
    UPDATE public.bodyshop_settlements SET do_reference = x.claim_no WHERE repair_card_id = x.repair_card_id;
    UPDATE public.bodyshop_old_job_files SET do_from_payments = false WHERE id = x.id;
  END LOOP;
END $do$;

SELECT public._payment_inbox_refresh_do_list_cache();
