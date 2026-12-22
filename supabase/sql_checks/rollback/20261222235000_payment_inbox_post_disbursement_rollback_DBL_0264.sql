-- Rollback of DBL-0264. Payments already posted stay on their files; the action table is kept as their record.
BEGIN;
DROP FUNCTION IF EXISTS public.payment_inbox_list_disbursements(text, text, integer, integer, boolean);
DROP FUNCTION IF EXISTS public.payment_inbox_disbursement_candidates(bigint, text);
DROP FUNCTION IF EXISTS public.payment_inbox_post_disbursement(bigint, integer, numeric, numeric, numeric, date, text, text);
DROP FUNCTION IF EXISTS public.payment_inbox_disbursement_on_file(bigint, text);
DROP FUNCTION IF EXISTS public.payment_inbox_undo_disbursement(bigint, text);
DROP FUNCTION IF EXISTS public._payment_inbox_disbursement_rows();
DROP FUNCTION IF EXISTS public._payment_inbox_split(text, numeric, numeric, numeric, numeric);

CREATE OR REPLACE FUNCTION public._payment_inbox_disbursement_rows()
RETURNS TABLE (event_id bigint, insurer text, claim_no text, vehicle text, net_amount numeric, gst_amount numeric, tds_amount numeric,
               utr text, paid_on date, mail_at timestamptz, subject text, mail_url text, is_batch boolean, card_id integer, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH ev AS MATERIALIZED (
    SELECT e.*, CASE WHEN e.event_type = 'mailbox_evidence' AND jsonb_typeof(e.payload #> '{extracted_payment,source_facts}') = 'object'
                     THEN e.payload #> '{extracted_payment,source_facts}' ELSE '{}'::jsonb END AS f
      FROM public.insurance_recon_events e
     WHERE e.effective_status = 'active'
       AND (e.event_type = 'payment_advisory'
            OR (e.event_type = 'mailbox_evidence'
                AND lower(coalesce(e.evidence_type, '')) ~ '(advice|advis|payment|remit|neft|transfer|settlement)'
                AND lower(coalesce(e.evidence_type, '')) !~ '(request|follow|failure|delay|vendor|supplier|internal|hold|misdirected|refund|customer|claimant|receipt|compilation|circulation|outbound|mixed|reference|correspond|rollup|summary|register|approval|dealer|locked)'))
  ), x AS (
    SELECT ev.id, ev.event_type, ev.match_key, ev.insurer, ev.claim_raw, ev.claim_norm, ev.vehicle, ev.email_subject, ev.gmail_references, ev.source_event_id,
      coalesce(public._payment_inbox_mail_at(ev.source_email_received_at, ev.email_date_ist, ev.gmail_references), ev.payment_date::timestamptz, ev.ingested_at) AS mail_at,
      coalesce(ev.net_inr, ev.net_advised_inr, n.v) AS net,
      coalesce(ev.gst_inr, g.v) AS gst, coalesce(ev.tds_inr, t.v) AS tds,
      nullif(upper(regexp_replace(coalesce(nullif(btrim(ev.utr), ''), u.v, ''), '[^0-9A-Za-z]', '', 'g')), '') AS utr,
      coalesce(ev.payment_date, CASE WHEN d.v ~ '^\d{4}-\d\d-\d\d' AND pg_input_is_valid(left(d.v, 10), 'date') THEN left(d.v, 10)::date END) AS paid_on
      FROM ev
      LEFT JOIN LATERAL (
        SELECT public._payment_inbox_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key !~* '(tds|gst|invoice|liability|prior|previous|earlier|excess|deduct|date|count|reference|_do_|^do_|estimate)'
           AND q.key ~* '(remittance|net|transfer|initiated|paid|payment_amount|advised|batch|^amount|base|claim_line|claim_amount)'
           AND public._payment_inbox_num(q.value) > 0
         ORDER BY CASE WHEN q.key ~* 'remittance|transfer|initiated' THEN 1 WHEN q.key ~* 'net' THEN 2 WHEN q.key ~* 'paid|payment_amount|^amount' THEN 3
                       WHEN q.key ~* 'batch' THEN 4 WHEN q.key ~* 'claim_' THEN 5 ELSE 6 END, q.key LIMIT 1) n ON true
      LEFT JOIN LATERAL (
        SELECT public._payment_inbox_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key ~* 'gst' AND q.key !~* '(tds|without|prior|previous|earlier|gstin|cgst|sgst|igst|rate|pending)' AND public._payment_inbox_num(q.value) > 0
         ORDER BY q.key LIMIT 1) g ON true
      LEFT JOIN LATERAL (
        SELECT public._payment_inbox_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key ~* 'tds' AND q.key !~* '(rate|percent)' AND public._payment_inbox_num(q.value) > 0 ORDER BY q.key LIMIT 1) t ON true
      LEFT JOIN LATERAL (
        SELECT q.value #>> '{}' AS v FROM jsonb_each(ev.f) q
         WHERE jsonb_typeof(q.value) = 'string' AND q.key ~* '^(utr|bank_ref|payment_ref|cmp_ref)' AND q.value #>> '{}' ~ '[0-9]{5}'
         ORDER BY (q.key ~* '^utr') DESC, q.key LIMIT 1) u ON true
      LEFT JOIN LATERAL (
        SELECT q.value #>> '{}' AS v FROM jsonb_each(ev.f) q
         WHERE jsonb_typeof(q.value) = 'string' AND q.key ~* '^(value_date|payment_date|advice_date|voucher_date)' ORDER BY q.key LIMIT 1) d ON true
  ), keyed AS (
    SELECT y.*, max(y.tds) OVER w AS any_tds, max(y.gst) OVER w AS any_gst, max(y.paid_on) OVER w AS any_paid_on FROM (
      SELECT z.*, coalesce(z.mk, '-') AS g1,
             coalesce(z.utr, CASE WHEN z.mk IS NULL THEN z.source_event_id ELSE round(coalesce(z.net, z.gst))::text END) AS g2
        FROM (SELECT x.*, nullif(btrim(x.match_key), '') AS mk FROM x WHERE coalesce(x.net, x.gst, 0) > 0) z
    ) y WINDOW w AS (PARTITION BY y.g1, y.g2)
  ), best AS (
    -- The same transfer is often mailed by the insurer, by the bank and in a report: keep one row.
    SELECT DISTINCT ON (g1, g2) keyed.*
      FROM keyed
     ORDER BY g1, g2, (net IS NOT NULL) DESC, (event_type = 'payment_advisory') DESC, mail_at DESC, id DESC
  ), cards AS MATERIALIZED (
    SELECT * FROM public._payment_inbox_cards()
  ), hits AS (
    SELECT b.id, c.card_id, 100 AS score FROM best b JOIN cards c ON c.claim_norm = b.claim_norm
    UNION ALL SELECT b.id, cs.repair_card_id, 95 FROM best b JOIN public.insurance_recon_claim_status cs ON cs.match_key = b.mk AND cs.repair_card_id IS NOT NULL
    UNION ALL SELECT b.id, c.card_id, 90 FROM best b JOIN cards c ON c.claim_digits = regexp_replace(b.claim_norm, '\D', '', 'g')
    UNION ALL SELECT b.id, c.card_id, 75 FROM best b JOIN cards c ON c.reg_norm <> '' AND c.reg_norm = public.insurance_recon_reg_norm_for_card_link(b.vehicle)
                 AND b.mail_at BETWEEN c.received_at AND c.received_at + interval '300 days'
                 AND public.insurance_recon_insurer_identity_compatible(b.insurer, c.insurer, c.account)
                 AND NOT public._payment_inbox_claims_conflict(b.claim_norm, c.claim_norm)
  ), top AS (
    SELECT DISTINCT ON (h.id) h.id, h.card_id FROM hits h JOIN cards c ON c.card_id = h.card_id ORDER BY h.id, h.score DESC, c.received_at DESC
  ), posted AS MATERIALIZED (
    SELECT l.repair_card_id, upper(regexp_replace(l.reference, '[^0-9A-Za-z]', '', 'g')) AS ref
      FROM public.bodyshop_settlement_lines l
     WHERE l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed AND l.reference IS NOT NULL
  )
  SELECT b.id, b.insurer, b.claim_raw, b.vehicle, b.net, b.any_gst, b.any_tds, b.utr, coalesce(b.paid_on, b.any_paid_on), b.mail_at, b.email_subject,
         public._payment_inbox_mail_url(b.gmail_references), b.mk IS NULL, t.card_id,
         CASE WHEN t.card_id IS NULL THEN 'no_file'
              WHEN s.do_payment_status = 'received'
                OR (length(b.utr) >= 6 AND EXISTS (SELECT 1 FROM posted p WHERE p.repair_card_id = t.card_id AND position(b.utr in p.ref) > 0)) THEN 'posted'
              ELSE 'not_posted' END
    FROM best b
    LEFT JOIN top t ON t.id = b.id
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = t.card_id
   WHERE NOT (b.mk IS NULL AND b.utr IS NOT NULL AND EXISTS (SELECT 1 FROM best o WHERE o.mk IS NOT NULL AND o.utr = b.utr))
$$;

CREATE OR REPLACE FUNCTION public.payment_inbox_list_disbursements(
  p_state text DEFAULT 'all', p_search text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  WITH r AS MATERIALIZED (
    SELECT d.*, c.job_card_no, c.customer_name, c.reg_number FROM public._payment_inbox_disbursement_rows() d
      LEFT JOIN public.bodyshop_repair_cards c ON c.id = d.card_id
  ), s AS (
    SELECT * FROM r WHERE v_q IS NULL
       OR position(v_q in lower(concat_ws(' ', insurer, claim_no, vehicle, utr, subject, net_amount, job_card_no, customer_name, reg_number))) > 0
  ), pg AS (
    SELECT * FROM s WHERE p_state = 'all' OR state = p_state ORDER BY mail_at DESC, event_id DESC
     LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM s WHERE p_state = 'all' OR state = p_state),
    'counts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, count(*) n FROM s GROUP BY state) z),
    'last_mail_at', (SELECT max(mail_at) FROM r),
    'rows', (SELECT coalesce(jsonb_agg((to_jsonb(pg) - 'job_card_no' - 'customer_name' - 'reg_number' - 'card_id')
        || jsonb_build_object('card', CASE WHEN card_id IS NOT NULL THEN public._payment_inbox_card_json(card_id) END)
        ORDER BY mail_at DESC, event_id DESC), '[]'::jsonb) FROM pg)) INTO v;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_file_detail(p_repair_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT public._payment_inbox_card_json(c.id) || jsonb_build_object(
    'branch', coalesce(c.branch_label, c.branch), 'sa_name', c.sa_name, 'delivered_at', c.delivered_at,
    'policy_no', c.insurance_policy_no, 'insurance_type', c.insurance_type, 'insurance_valid_date', c.insurance_valid_date,
    'surveyor_name', c.surveyor_name, 'surveyor_contact', c.surveyor_contact, 'survey_status', c.survey_status, 'survey_date', c.survey_date,
    'estimated_amount', c.estimated_amount, 'approved_amount', c.insurance_approved_amount,
    'invoice_date', s.invoice_date, 'do_status', coalesce(s.do_status, c.do_status), 'do_reference', s.do_reference,
    'insurance_received', coalesce(l.insurance, 0), 'customer_paid', coalesce(l.customer, 0))
    INTO v
    FROM public.bodyshop_repair_cards c
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
    LEFT JOIN LATERAL (
      SELECT sum(x.amount) FILTER (WHERE x.party = 'insurance' AND x.line_type = 'do_component' AND x.component IN ('MAIN', 'GST', 'TDS')) AS insurance,
             sum(x.amount) FILTER (WHERE x.party = 'customer' AND x.line_type = 'receipt' AND x.component = 'CUSTOMER') AS customer
        FROM public.bodyshop_settlement_lines x WHERE x.settlement_id = s.id AND NOT x.is_reversed) l ON true
   WHERE c.id = p_repair_card_id;
  IF v IS NULL THEN RAISE EXCEPTION 'Repair file not found' USING ERRCODE = 'P0002'; END IF;
  RETURN v;
END $$;

REVOKE ALL ON FUNCTION public._payment_inbox_disbursement_rows() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.payment_inbox_list_disbursements(text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_inbox_list_disbursements(text, text, integer, integer) TO authenticated;
COMMIT;
