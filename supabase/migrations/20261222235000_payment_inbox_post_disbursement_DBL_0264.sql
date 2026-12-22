-- DBL-0264 — Payment Inbox, Disbursements: match an insurer payment to a repair file and post it there, with undo.
-- A payment that seems to be on the file already is shown apart (state 'check'), so it is not posted twice.
-- Rollback: supabase/sql_checks/rollback/20261222235000_payment_inbox_post_disbursement_rollback_DBL_0264.sql
BEGIN;

CREATE TABLE IF NOT EXISTS public.payment_inbox_disbursement_actions (
  id              bigserial PRIMARY KEY,
  pay_key         text NOT NULL,
  event_id        bigint NOT NULL,
  action          text NOT NULL CHECK (action IN ('posted', 'on_file')),   -- on_file: a person said it was there already
  repair_card_id  integer,
  line_ids        bigint[] NOT NULL DEFAULT '{}',                          -- bodyshop_settlement_lines.id
  main_amount     numeric(14,2) NOT NULL DEFAULT 0,
  gst_amount      numeric(14,2) NOT NULL DEFAULT 0,
  tds_amount      numeric(14,2) NOT NULL DEFAULT 0,
  note            text,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  undone_by       text,
  undone_at       timestamptz,
  undo_reason     text
);
CREATE INDEX IF NOT EXISTS payment_inbox_disbursement_actions_key_idx ON public.payment_inbox_disbursement_actions (pay_key) WHERE undone_at IS NULL;
ALTER TABLE public.payment_inbox_disbursement_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_inbox_disbursement_actions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.payment_inbox_disbursement_actions_id_seq FROM PUBLIC, anon, authenticated;

-- How a payment is written on the file. The money received is always "net"; TDS comes on top of it.
-- Most insurers pay the GST inside the net. ICICI, and any mail where net + GST + TDS makes the DO, holds it back
-- and pays it later: then only the net is posted.
CREATE OR REPLACE FUNCTION public._payment_inbox_split(p_insurer text, p_net numeric, p_gst numeric, p_tds numeric, p_do numeric,
  OUT main_part numeric, OUT gst_part numeric, OUT tds_part numeric, OUT gst_separate boolean)
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  p_net := coalesce(p_net, 0); p_gst := greatest(coalesce(p_gst, 0), 0); p_tds := greatest(coalesce(p_tds, 0), 0);
  gst_separate := false; tds_part := round(p_tds, 2);
  IF p_net = 0 OR abs(p_net - p_gst) <= 1 THEN            -- a GST-only payment
    main_part := 0; gst_part := round(p_gst, 2); RETURN;
  END IF;
  IF p_gst > 0 THEN
    gst_separate := CASE WHEN p_gst > p_net THEN true WHEN abs(p_net + p_tds - p_do) <= 2 THEN false
                         WHEN abs(p_net + p_gst + p_tds - p_do) <= 2 THEN true ELSE coalesce(p_insurer, '') ~* 'icici' END;
  END IF;
  gst_part := CASE WHEN gst_separate THEN 0 ELSE round(p_gst, 2) END;
  main_part := round(p_net - gst_part, 2);
END $$;

DROP FUNCTION IF EXISTS public._payment_inbox_disbursement_rows();
CREATE OR REPLACE FUNCTION public._payment_inbox_disbursement_rows()
RETURNS TABLE (event_id bigint, insurer text, claim_no text, vehicle text, net_amount numeric, gst_amount numeric, tds_amount numeric,
               utr text, paid_on date, mail_at timestamptz, subject text, mail_url text, is_batch boolean, card_id integer, state text,
               pay_key text, main_part numeric, gst_part numeric, tds_part numeric, gst_separate boolean, posted_amount numeric, action_id bigint, action text, action_by text)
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
  ), lines AS MATERIALIZED (
    SELECT l.id, l.repair_card_id, l.component, l.amount, upper(regexp_replace(l.reference, '[^0-9A-Za-z]', '', 'g')) AS ref
      FROM public.bodyshop_settlement_lines l
     WHERE l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
  ), acts AS MATERIALIZED (
    -- An entry reversed on the desk no longer counts.
    SELECT a.* FROM public.payment_inbox_disbursement_actions a
     WHERE a.undone_at IS NULL AND (a.action = 'on_file' OR EXISTS (SELECT 1 FROM lines l WHERE l.id = ANY (a.line_ids)))
  ), j AS (
    SELECT b.*, b.g1 || '|' || b.g2 AS pay_key, a.id AS action_id, a.action, a.created_by AS action_by, a.got,
           coalesce(a.repair_card_id, t.card_id, o.repair_card_id) AS file_id, o.repair_card_id IS NOT NULL AS utr_elsewhere
      FROM best b
      LEFT JOIN top t ON t.id = b.id
      LEFT JOIN LATERAL (
        SELECT max(x.id) AS id, (array_agg(x.action ORDER BY x.id DESC))[1] AS action, (array_agg(x.created_by ORDER BY x.id DESC))[1] AS created_by,
               (array_agg(x.repair_card_id ORDER BY x.id DESC))[1] AS repair_card_id, coalesce(sum(x.main_amount + x.gst_amount), 0) AS got
          FROM acts x WHERE x.pay_key = b.g1 || '|' || b.g2 OR x.event_id = b.id) a ON true
      LEFT JOIN LATERAL (  -- typed on the desk, on a file this mail does not match by itself
        SELECT l.repair_card_id FROM lines l
         WHERE a.id IS NULL AND t.card_id IS NULL AND b.mk IS NOT NULL AND length(b.utr) >= 8 AND position(b.utr in l.ref) > 0 LIMIT 1) o ON true
   WHERE NOT (b.mk IS NULL AND b.utr IS NOT NULL AND EXISTS (SELECT 1 FROM best o WHERE o.mk IS NOT NULL AND o.utr = b.utr))
  )
  SELECT j.id, j.insurer, j.claim_raw, j.vehicle, j.net, j.any_gst, j.any_tds, j.utr, coalesce(j.paid_on, j.any_paid_on), j.mail_at, j.email_subject,
         public._payment_inbox_mail_url(j.gmail_references), j.mk IS NULL, j.file_id,
         CASE WHEN j.action = 'on_file' OR j.got >= coalesce(j.net, j.any_gst) - 1 AND j.got > 0 OR j.utr_elsewhere THEN 'posted'
              WHEN j.file_id IS NULL THEN 'no_file'
              WHEN s.do_payment_status = 'received'
                OR (length(j.utr) >= 6 AND EXISTS (SELECT 1 FROM lines l WHERE l.repair_card_id = j.file_id AND position(j.utr in l.ref) > 0)) THEN 'posted'
              -- The insurer's money is on the file and this payment does not fit in what is left, or the same figure is there.
              WHEN j.got = 0 AND EXISTS (SELECT 1 FROM lines l WHERE l.repair_card_id = j.file_id
                AND (sp.main_part + sp.gst_part + sp.tds_part > s.insurance_due_amount + 1
                     OR sp.main_part > 1 AND abs(l.amount - sp.main_part) <= 1 AND l.component = 'MAIN'
                     OR sp.gst_part > 1 AND abs(l.amount - sp.gst_part) <= 1 AND l.component = 'GST')) THEN 'check'
              ELSE 'not_posted' END,
         j.pay_key, sp.main_part, sp.gst_part, sp.tds_part, sp.gst_separate, j.got, j.action_id, j.action, j.action_by
    FROM j
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = j.file_id
    LEFT JOIN LATERAL public._payment_inbox_split(j.insurer, j.net, j.any_gst, j.any_tds, s.do_amount) sp ON true
$$;

-- p_checks false keeps the answer of DBL-0260 for a page opened before this change: 'check' reads as 'not_posted'.
DROP FUNCTION IF EXISTS public.payment_inbox_list_disbursements(text, text, integer, integer);
CREATE OR REPLACE FUNCTION public.payment_inbox_list_disbursements(
  p_state text DEFAULT 'all', p_search text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_checks boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  WITH r AS MATERIALIZED (
    SELECT d.event_id, d.insurer, d.claim_no, d.vehicle, d.net_amount, d.gst_amount, d.tds_amount, d.utr, d.paid_on, d.mail_at, d.subject,
           d.mail_url, d.is_batch, d.card_id, CASE WHEN d.state = 'check' AND NOT p_checks THEN 'not_posted' ELSE d.state END AS state,
           d.main_part, d.gst_part, d.tds_part, d.gst_separate, d.posted_amount, d.action_id, d.action, d.action_by,
           c.job_card_no, c.customer_name, c.reg_number FROM public._payment_inbox_disbursement_rows() d
      LEFT JOIN public.bodyshop_repair_cards c ON c.id = d.card_id
  ), s AS (
    SELECT * FROM r WHERE v_q IS NULL
       OR position(v_q in lower(concat_ws(' ', insurer, claim_no, vehicle, utr, subject, net_amount, job_card_no, customer_name, reg_number))) > 0
  ), pg AS (
    SELECT * FROM s WHERE p_state = 'all' OR state = p_state ORDER BY mail_at DESC, event_id DESC
     LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)
  )
  SELECT jsonb_build_object(
    'can_modify', public.accounts_can_modify(),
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
    'insurance_due', s.insurance_due_amount,
    'insurance_lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('component', y.component, 'amount', y.amount, 'date', y.txn_date, 'reference', y.reference) ORDER BY y.txn_date, y.id), '[]'::jsonb)
                          FROM public.bodyshop_settlement_lines y WHERE y.settlement_id = s.id AND y.party = 'insurance' AND y.line_type IN ('do_component', 'waiver') AND NOT y.is_reversed),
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

CREATE OR REPLACE FUNCTION public.payment_inbox_disbursement_candidates(p_event_id bigint, p_search text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d record; v_reg text; v_claim text; v_total numeric; v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  IF nullif(btrim(p_search), '') IS NOT NULL THEN RETURN public.payment_inbox_do_candidates('', p_search); END IF;
  SELECT * INTO d FROM public._payment_inbox_disbursement_rows() r WHERE r.event_id = p_event_id;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  v_reg := public.insurance_recon_reg_norm_for_card_link(d.vehicle);
  v_claim := public.normalize_insurance_claim_no(d.claim_no);
  v_total := d.main_part + d.gst_part + d.tds_part;
  WITH sc AS (
    SELECT c.card_id, c.received_at,
      coalesce(c.card_id = d.card_id OR c.claim_norm = v_claim, false) AS by_claim,
      coalesce(c.reg_norm <> '' AND c.reg_norm = v_reg, false) AS by_reg,
      coalesce(public.insurance_recon_insurer_identity_compatible(d.insurer, c.insurer, c.account), false) AS by_insurer,
      coalesce(abs(s.insurance_due_amount - v_total) <= 2, false) AS by_amount
      FROM public._payment_inbox_cards() c LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.card_id
     WHERE c.received_at BETWEEN d.mail_at - interval '400 days' AND d.mail_at OR c.card_id = d.card_id
  ), best AS (
    SELECT sc.*, least(100, by_claim::int * 90 + by_reg::int * 55 + by_amount::int * 40 + by_insurer::int * 20) AS score FROM sc
     WHERE by_claim OR by_reg OR (by_insurer AND by_amount) ORDER BY score DESC, received_at DESC LIMIT 8
  )
  SELECT coalesce(jsonb_agg(public._payment_inbox_card_json(card_id) || jsonb_build_object('score', score, 'reasons', to_jsonb(array_remove(ARRAY[
      CASE WHEN by_claim THEN 'Claim no.' END, CASE WHEN by_reg THEN 'Car no.' END, CASE WHEN by_insurer THEN 'Insurer' END,
      CASE WHEN by_amount THEN 'Amount due from insurer' END], NULL))) ORDER BY score DESC, received_at DESC), '[]'::jsonb) INTO v FROM best;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_post_disbursement(
  p_event_id bigint, p_repair_card_id integer, p_main numeric, p_gst numeric, p_tds numeric, p_date date, p_reference text, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE
  d record; s public.bodyshop_settlements%ROWTYPE; v_actor text; v_max bigint; v_ids bigint[]; v_id bigint; v_warn text;
  v_main numeric := round(greatest(coalesce(p_main, 0), 0), 2); v_gst numeric := round(greatest(coalesce(p_gst, 0), 0), 2);
  v_tds numeric := round(greatest(coalesce(p_tds, 0), 0), 2);
  v_ref text := nullif(btrim(p_reference), ''); v_reason text := nullif(btrim(p_reason), ''); v_utr text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  -- The same lock as the automatic mail reconciliation, so the two never post on one file together.
  PERFORM pg_advisory_xact_lock(883421, p_repair_card_id);
  PERFORM pg_advisory_xact_lock(883422, hashint8(p_event_id));
  SELECT * INTO d FROM public._payment_inbox_disbursement_rows() r WHERE r.event_id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found. Refresh the list.' USING ERRCODE = 'P0002'; END IF;
  IF d.state = 'posted' THEN RAISE EXCEPTION 'This payment is already on the file. Refresh the list.' USING ERRCODE = '23514'; END IF;
  IF v_main + v_gst <= 0 THEN RAISE EXCEPTION 'Enter the amount received' USING ERRCODE = '23514'; END IF;
  IF v_main + v_gst > coalesce(d.net_amount, 0) + (CASE WHEN d.net_amount IS NULL OR d.gst_separate THEN coalesce(d.gst_amount, 0) ELSE 0 END) - d.posted_amount + 1 THEN
    RAISE EXCEPTION 'The amount is more than this payment' USING ERRCODE = '23514';
  END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN RAISE EXCEPTION 'Check the payment date' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = p_repair_card_id AND coalesce(c.overall_status, '') <> 'cancelled') THEN
    RAISE EXCEPTION 'Repair file not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO s FROM public.bodyshop_settlements x WHERE x.repair_card_id = p_repair_card_id;
  IF s.do_amount IS NULL THEN RAISE EXCEPTION 'This file has no DO amount. Apply the DO first.' USING ERRCODE = '23514'; END IF;

  IF v_reason IS NULL THEN
    v_utr := upper(regexp_replace(coalesce(v_ref, ''), '[^0-9A-Za-z]', '', 'g'));
    SELECT CASE WHEN length(v_utr) >= 6 AND position(v_utr in upper(regexp_replace(coalesce(l.reference, ''), '[^0-9A-Za-z]', '', 'g'))) > 0
                THEN 'This UTR is already on the file' ELSE format('₹%s is already on the file', l.amount) END
      INTO v_warn FROM public.bodyshop_settlement_lines l
     WHERE l.repair_card_id = p_repair_card_id AND l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
       AND (length(v_utr) >= 6 AND position(v_utr in upper(regexp_replace(coalesce(l.reference, ''), '[^0-9A-Za-z]', '', 'g'))) > 0
            OR l.component = 'MAIN' AND v_main > 0 AND abs(l.amount - v_main) <= 1 OR l.component = 'GST' AND v_gst > 0 AND abs(l.amount - v_gst) <= 1)
     LIMIT 1;
    IF v_warn IS NULL AND v_main + v_gst + v_tds > coalesce(s.insurance_due_amount, 0) + 1 THEN
      v_warn := format('The insurer owes only ₹%s on this file', coalesce(s.insurance_due_amount, 0));
    END IF;
    IF v_warn IS NOT NULL THEN RAISE EXCEPTION '%. Write a reason to post it anyway.', v_warn USING ERRCODE = '23514'; END IF;
  END IF;

  SELECT coalesce(max(l.id), 0) INTO v_max FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = p_repair_card_id;
  PERFORM public.add_bodyshop_settlement_line(
    p_repair_card_id := p_repair_card_id, p_txn_date := p_date, p_reference := v_ref,
    p_remarks := concat_ws(' · ', 'Payment Inbox', v_reason), p_main_amount := v_main, p_gst_amount := v_gst, p_tds_amount := v_tds);
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  SELECT array_agg(l.id ORDER BY l.id) INTO v_ids FROM public.bodyshop_settlement_lines l
   WHERE l.repair_card_id = p_repair_card_id AND l.id > v_max AND l.party = 'insurance' AND l.line_type = 'do_component'
     AND l.actor_email IS NOT DISTINCT FROM v_actor AND l.import_row_token IS NULL;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'The payment was not saved. Try again.'; END IF;
  INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, line_ids, main_amount, gst_amount, tds_amount, note, created_by)
  VALUES (d.pay_key, d.event_id, 'posted', p_repair_card_id, v_ids, v_main, v_gst, v_tds, v_reason, v_actor) RETURNING id INTO v_id;
  RETURN jsonb_build_object('action_id', v_id, 'card', public._payment_inbox_card_json(p_repair_card_id));
END $$;

-- "It is on the file already": closes the row, writes nothing on the file.
CREATE OR REPLACE FUNCTION public.payment_inbox_disbursement_on_file(p_event_id bigint, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d record; v_actor text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  PERFORM pg_advisory_xact_lock(883422, hashint8(p_event_id));
  SELECT * INTO d FROM public._payment_inbox_disbursement_rows() r WHERE r.event_id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found. Refresh the list.' USING ERRCODE = 'P0002'; END IF;
  IF d.state = 'posted' THEN RAISE EXCEPTION 'Already closed. Refresh the list.' USING ERRCODE = '23514'; END IF;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, note, created_by)
  VALUES (d.pay_key, d.event_id, 'on_file', d.card_id, nullif(btrim(p_note), ''), v_actor);
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_undo_disbursement(p_action_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE a public.payment_inbox_disbursement_actions%ROWTYPE; v_actor text; v_line bigint;
BEGIN
  PERFORM public._payment_inbox_require(true);
  IF nullif(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Write a reason' USING ERRCODE = '23514'; END IF;
  SELECT * INTO a FROM public.payment_inbox_disbursement_actions WHERE id = p_action_id FOR UPDATE;
  IF NOT FOUND OR a.undone_at IS NOT NULL THEN RAISE EXCEPTION 'Already undone' USING ERRCODE = '23514'; END IF;
  -- Not a loop over the table itself: the reversal alters the table and refuses while a query on it is open.
  FOREACH v_line IN ARRAY a.line_ids LOOP
    IF EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.id = v_line AND NOT l.is_reversed) THEN
      PERFORM public.reverse_bodyshop_settlement_line(v_line, 'Payment Inbox: ' || btrim(p_reason));
    END IF;
  END LOOP;
  SELECT x.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() x;
  UPDATE public.payment_inbox_disbursement_actions SET undone_at = now(), undone_by = v_actor, undo_reason = btrim(p_reason) WHERE id = a.id;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
            AND p.proname IN ('_payment_inbox_split', 'payment_inbox_list_disbursements', '_payment_inbox_disbursement_rows', 'payment_inbox_disbursement_candidates',
                              'payment_inbox_post_disbursement', 'payment_inbox_disbursement_on_file', 'payment_inbox_undo_disbursement') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname LIKE 'payment\_inbox\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig); END IF;
  END LOOP;
END $$;

-- Stops the whole change if the list does not work.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public._payment_inbox_disbursement_rows() r
              WHERE r.state NOT IN ('posted', 'not_posted', 'check', 'no_file') OR r.main_part IS NULL
                 OR abs(r.main_part + r.gst_part - coalesce(r.net_amount, r.gst_amount)) > 1.01) THEN
    RAISE EXCEPTION 'payment inbox: disbursement rows failed the check';
  END IF;
END $$;

COMMIT;
