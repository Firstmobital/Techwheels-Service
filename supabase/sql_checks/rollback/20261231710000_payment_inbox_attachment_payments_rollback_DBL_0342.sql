-- Rollback of DBL-0342. Payments already posted from a file stay on their Bodyshop files; their rows leave the Disbursements list.
-- Delete the edge function payment-inbox-attachments afterwards.
BEGIN;
SELECT cron.unschedule('payment-inbox-attachments');

CREATE OR REPLACE FUNCTION public._payment_inbox_disbursement_rows()
 RETURNS TABLE(event_id bigint, insurer text, claim_no text, vehicle text, net_amount numeric, gst_amount numeric, tds_amount numeric, utr text, paid_on date, mail_at timestamp with time zone, subject text, mail_url text, is_batch boolean, card_id integer, state text, pay_key text, main_part numeric, gst_part numeric, tds_part numeric, gst_separate boolean, posted_amount numeric, action_id bigint, action text, action_by text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH ev AS MATERIALIZED (
    SELECT e.*, CASE WHEN e.event_type = 'mailbox_evidence' AND jsonb_typeof(e.payload #> '{extracted_payment,source_facts}') = 'object'
                     THEN e.payload #> '{extracted_payment,source_facts}' ELSE '{}'::jsonb END AS f
      FROM public.insurance_recon_events e
     WHERE e.effective_status = 'active'
       AND (e.event_type = 'payment_advisory'
            OR (e.event_type = 'mailbox_evidence'
                AND lower(coalesce(e.evidence_type, '')) ~ '(advice|advis|payment|remit|neft|transfer|settlement)'
                AND lower(coalesce(e.evidence_type, '')) !~ '(request|follow|failure|delay|vendor|supplier|internal|hold|misdirected|refund|customer|claimant|receipt|compilation|circulation|outbound|mixed|reference|correspond|rollup|summary|register|approval|dealer|locked)'))
  ), x0 AS (
    SELECT ev.id, ev.event_type, ev.match_key, ev.insurer, ev.claim_raw, ev.claim_norm, ev.vehicle, ev.email_subject, ev.gmail_references, ev.source_event_id, ev.f ->> 'settlement_reference' AS settle_ref,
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
  ), x1 AS MATERIALIZED (
    -- DBL-0298: a mail without a claim no. The UTR may stand under another name or only in the subject.
    SELECT x0.*, nullif(btrim(x0.match_key), '') IS NULL AS no_claim,
           CASE WHEN x0.utr IS NULL AND nullif(btrim(x0.match_key), '') IS NULL
                THEN nullif(upper(regexp_replace(coalesce(CASE WHEN x0.settle_ref ~ '[0-9]{5}' THEN x0.settle_ref END,
                       (regexp_match(x0.email_subject, 'UTR *: *([A-Za-z0-9]{10,})'))[1], ''), '[^0-9A-Za-z]', '', 'g')), '')
                ELSE x0.utr END AS utr2
      FROM x0
  ), utr_open AS MATERIALIZED (  -- UTRs that no payment with a claim no. has
    SELECT DISTINCT a.utr2 FROM x1 a
     WHERE a.no_claim AND length(a.utr2) >= 10 AND a.net > 0
       AND NOT EXISTS (SELECT 1 FROM x1 b WHERE NOT b.no_claim AND b.utr2 = a.utr2 AND coalesce(b.net, b.gst, 0) > 0)
  ), utr_claim AS MATERIALIZED (
    -- DBL-0298: another mail names the claim for the same UTR. Used only when all such mails, and their rows for this UTR, name one claim.
    SELECT u.utr2, (array_agg(e.match_key ORDER BY e.id DESC))[1] AS match_key, (array_agg(e.claim_raw ORDER BY e.id DESC))[1] AS claim_raw,
           min(e.claim_norm) AS claim_norm, (array_agg(e.vehicle ORDER BY e.vehicle IS NULL, e.id DESC))[1] AS vehicle
      FROM public.insurance_recon_events e
      CROSS JOIN LATERAL (SELECT e.payload::text AS t OFFSET 0) p  -- read once per mail
      CROSS JOIN LATERAL (SELECT w.utr2 FROM utr_open w WHERE position(w.utr2 in p.t) > 0) u
     WHERE e.effective_status = 'active' AND e.event_type IN ('payment_advisory', 'mailbox_evidence')
       AND nullif(btrim(e.match_key), '') IS NOT NULL AND e.claim_norm IS NOT NULL
     GROUP BY u.utr2
    HAVING count(DISTINCT e.claim_norm) = 1
       AND NOT bool_or(EXISTS (
             SELECT 1 FROM jsonb_path_query(e.payload, 'strict $.**') r
              WHERE jsonb_typeof(r) = 'object' AND position(u.utr2 in r::text) > 0
                AND public.normalize_insurance_claim_no(coalesce(r ->> 'claim', r ->> 'claim_number', r ->> 'claim_no', r ->> 'claim_as_printed')) <> e.claim_norm))
  ), x AS (
    SELECT x1.id, x1.event_type, coalesce(c.match_key, x1.match_key) AS match_key, x1.insurer, coalesce(c.claim_raw, x1.claim_raw) AS claim_raw,
           coalesce(c.claim_norm, x1.claim_norm) AS claim_norm, coalesce(nullif(btrim(x1.vehicle), ''), c.vehicle) AS vehicle,
           x1.email_subject, x1.gmail_references, x1.source_event_id, x1.mail_at, x1.net, x1.gst, x1.tds, x1.utr2 AS utr, x1.paid_on
      FROM x1 LEFT JOIN utr_claim c ON x1.no_claim AND c.utr2 = x1.utr2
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
              -- DBL-0291: a DO taken from a payment is always fully paid, so it says nothing about the next payment
              WHEN s.do_payment_status = 'received' AND NOT public._payment_inbox_do_from_payment(j.file_id)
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
$function$;

CREATE OR REPLACE FUNCTION public._payment_inbox_clear_matches()
 RETURNS TABLE(event_id bigint, card_id integer, what text, main_amount numeric, gst_amount numeric, tds_amount numeric, paid_on date, utr text, sure boolean, state text, why text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH r AS MATERIALIZED (
    SELECT * FROM public._payment_inbox_disbursement_rows() x WHERE NOT x.is_batch
  ), cards AS MATERIALIZED (
    SELECT c.*, s.insurance_due_amount AS due, s.do_amount AS s_do,
           coalesce(l.n, 0) AS n, coalesce(l.total, 0) AS l_total, coalesce(l.gst, 0) AS l_gst, coalesce(l.tds, 0) AS l_tds
      FROM public._payment_inbox_cards() c
      JOIN public.bodyshop_settlements s ON s.repair_card_id = c.card_id
      LEFT JOIN (SELECT b.repair_card_id, count(*) AS n, sum(b.amount) AS total, sum(b.amount) FILTER (WHERE b.component = 'GST') AS gst,
                        sum(b.amount) FILTER (WHERE b.component = 'TDS') AS tds
                   FROM public.bodyshop_settlement_lines b
                  WHERE b.party = 'insurance' AND b.line_type = 'do_component' AND NOT b.is_reversed GROUP BY 1) l ON l.repair_card_id = c.card_id
     WHERE s.do_amount > 0
  ), o AS MATERIALIZED (  -- open payments a person has not decided on or undone
    SELECT r.*, public.normalize_insurance_claim_no(r.claim_no) AS cn, regexp_replace(coalesce(r.claim_no, ''), '\D', '', 'g') AS cd,
           public.insurance_recon_reg_norm_for_card_link(r.vehicle) AS rn
      FROM r
     WHERE r.state <> 'posted' AND r.posted_amount = 0
       AND NOT EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions a
                        WHERE a.undone_at IS NOT NULL AND (a.pay_key = r.pay_key OR a.event_id = r.event_id))
  ), pair AS MATERIALIZED (  -- joined first, compared after: the comparisons are slow
    SELECT o.event_id, o.insurer, o.cn, o.cd, o.rn, o.mail_at, c.card_id, c.insurer AS c_insurer, c.account, c.claim_norm, c.claim_digits, c.reg_norm, c.received_at
      FROM o JOIN cards c ON c.card_id = o.card_id WHERE coalesce(o.rn, '') = '' OR c.reg_norm = o.rn
    UNION ALL
    SELECT o.event_id, o.insurer, o.cn, o.cd, o.rn, o.mail_at, c.card_id, c.insurer, c.account, c.claim_norm, c.claim_digits, c.reg_norm, c.received_at
      FROM o JOIN cards c ON c.reg_norm = o.rn WHERE o.card_id IS NULL AND o.rn <> ''
  ), link AS MATERIALIZED (
    -- sure: the claim no. is the file's own. Otherwise the car and the insurer agree and only an exact amount counts.
    SELECT q.event_id, q.card_id, coalesce(q.claim_norm = q.cn OR q.claim_digits = q.cd, false) AS sure
      FROM pair q
     WHERE (coalesce(btrim(q.c_insurer), '') = '' OR public.insurance_recon_insurer_identity_compatible(q.insurer, q.c_insurer, q.account))
       AND (q.claim_norm = q.cn OR q.claim_digits = q.cd
            OR q.reg_norm = q.rn AND q.mail_at BETWEEN q.received_at AND q.received_at + interval '300 days'
               AND (NOT public._payment_inbox_claims_conflict(q.cn, q.claim_norm)
                    -- Tata AIG and IFFCO use a second number of another kind in their payment mails
                    OR q.insurer ~* 'tata' AND q.cn ~ '^3\d{9}$' AND q.claim_norm ~ '^TP'
                    OR q.insurer ~* 'iffco' AND q.cn ~ '^38[A-Z]' AND q.claim_norm !~ '^38[A-Z]'))
  ), p AS MATERIALIZED (
    SELECT o.event_id, o.insurer, o.utr, o.state, o.net_amount, coalesce(o.gst_amount, 0) AS gst_amount, coalesce(o.tds_amount, 0) AS tds_amount,
           k.sure, c.card_id, c.s_do, coalesce(c.due, 0) AS due, c.n, c.l_total, c.l_gst, c.l_tds, sp.main_part, sp.gst_part, sp.tds_part, sp.gst_separate,
           coalesce(o.paid_on, (SELECT (public._payment_inbox_mail_at(e.source_email_received_at, e.email_date_ist, e.gmail_references) AT TIME ZONE 'Asia/Kolkata')::date
                                  FROM public.insurance_recon_events e WHERE e.id = o.event_id)) AS paid_on
      FROM o JOIN link k ON k.event_id = o.event_id JOIN cards c ON c.card_id = k.card_id
      CROSS JOIN LATERAL public._payment_inbox_split(o.insurer, o.net_amount, o.gst_amount, o.tds_amount, c.s_do) sp
  ), gst_all AS MATERIALIZED (  -- all GST payments mailed for a file, each amount once
    SELECT g.card_id, sum(g.amt) AS total FROM (SELECT DISTINCT r.card_id, r.gst_part AS amt FROM r WHERE r.card_id IS NOT NULL AND r.main_part = 0 AND r.gst_part > 0) g GROUP BY 1
  ), gst_open AS MATERIALIZED (
    SELECT g.card_id, sum(g.amt) AS total FROM (SELECT DISTINCT p.card_id, p.gst_part AS amt FROM p WHERE p.main_part = 0 AND p.gst_part > 0) g GROUP BY 1
  ), d AS (
    SELECT p.*, ga.total AS gst_mailed, go.total AS gst_open,
      CASE
        WHEN p.main_part = 0 AND p.gst_part > 0 THEN
          CASE WHEN p.sure AND p.l_gst > 0 AND (abs(go.total - p.l_gst) <= 1.5 OR abs(ga.total - p.l_gst) <= 1.5) THEN 'on_file'
               WHEN abs(go.total - p.due) <= 1.5 THEN 'post'
               WHEN p.sure AND go.total <= p.due + 1 AND abs(p.l_gst + go.total - p.s_do * 18 / 118) <= 1.5 THEN 'post' END
        WHEN p.main_part > 0 THEN
          CASE WHEN p.sure AND p.n > 0 AND p.due > 2 AND NOT p.gst_separate AND abs(p.net_amount + p.tds_amount - p.s_do) <= 1.5
                    AND abs(p.due - p.tds_amount) <= 1.5 AND abs(p.l_total - p.net_amount) <= 1.5 THEN 'balance'
               WHEN p.sure AND p.n > 0 AND p.due > 2 AND p.gst_separate AND abs(p.net_amount + p.gst_amount + p.tds_amount - p.s_do) <= 1.5
                    AND abs(ga.total - p.gst_amount) <= 1.5 AND abs(p.l_gst - p.gst_amount) <= 1.5 AND p.l_tds > 0
                    AND EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = p.card_id AND l.party = 'insurance' AND l.line_type = 'do_component'
                                   AND NOT l.is_reversed AND l.component = 'MAIN' AND abs(l.amount - p.gst_amount) <= 1.5) THEN 'balance'
               WHEN p.n > 0 AND (abs(p.net_amount - p.l_total) <= 1.5 OR abs(p.net_amount + p.tds_amount - p.l_total) <= 1.5
                    OR (p.gst_part = 0 OR abs(p.gst_part - p.l_gst) <= 1.5) AND EXISTS (
                         SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = p.card_id AND l.party = 'insurance' AND l.line_type = 'do_component'
                            AND NOT l.is_reversed AND l.component = 'MAIN' AND abs(l.amount - p.main_part) <= 1)) THEN 'on_file'
               WHEN abs(p.main_part + p.gst_part + p.tds_part + CASE WHEN p.gst_separate THEN p.gst_amount ELSE 0 END - p.due) <= 1.5
                    -- the GST comes later and the mail does not say how much TDS was cut: for a person
                    AND (NOT p.gst_separate OR p.tds_part > 0) THEN 'post' END
      END AS what
      FROM p LEFT JOIN gst_all ga ON ga.card_id = p.card_id LEFT JOIN gst_open go ON go.card_id = p.card_id
  ), one AS (
    SELECT d.*, d.main_part = 0 AND abs(d.l_gst - d.gst_open) <= 1.5 AS gst_in_main,  -- the main payment was split wrongly before
           count(*) OVER (PARTITION BY d.event_id) AS files,
           count(*) FILTER (WHERE d.what IN ('post', 'balance') AND d.main_part > 0) OVER (PARTITION BY d.card_id) AS mains,
           count(*) FILTER (WHERE d.what = 'post' AND d.main_part = 0) OVER (PARTITION BY d.card_id) AS gsts,
           row_number() OVER (PARTITION BY d.card_id, d.what, d.main_part, d.gst_part ORDER BY (d.utr IS NOT NULL) DESC, d.paid_on NULLS LAST, d.event_id) AS copy
      FROM d WHERE d.what IS NOT NULL
  )
  SELECT one.event_id, one.card_id,
         CASE WHEN one.what = 'post' AND one.copy > 1 THEN 'on_file' ELSE one.what END,
         CASE WHEN one.what = 'balance' THEN one.due WHEN one.what <> 'post' OR one.copy > 1 THEN 0 WHEN one.gst_in_main THEN one.gst_part ELSE one.main_part END,
         CASE WHEN one.what <> 'post' OR one.copy > 1 OR one.gst_in_main THEN 0 ELSE one.gst_part END,
         CASE WHEN one.what <> 'post' OR one.copy > 1 THEN 0 ELSE one.tds_part END,
         one.paid_on, one.utr, one.sure, one.state,
         CASE WHEN one.what = 'balance' AND one.gst_separate THEN 'The mails pay the full DO. On the file the GST figure was typed as Main, so the rest of Main is missing'
              WHEN one.what = 'balance' THEN 'The mail pays the full DO. On the file the TDS was taken off twice, so this much of Main is missing'
              WHEN one.what = 'post' AND one.copy > 1 THEN 'Second mail of the same payment'
              WHEN one.what = 'on_file' THEN 'The same money is already on the file'
              WHEN one.gst_in_main THEN 'The GST payment is exactly what is left. The file already has this GST, so it goes to Main'
              WHEN one.main_part = 0 THEN 'The GST payment fits the DO'
              ELSE 'The payment is exactly what is left' END
    FROM one
   WHERE one.files = 1 AND (one.what = 'on_file' OR one.paid_on IS NOT NULL AND one.mains <= 1 AND NOT (one.mains > 0 AND one.gsts > 0))
$function$;

CREATE OR REPLACE FUNCTION public._payment_inbox_apply_clear(p_card_ids integer[], p_auto boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_cards integer[]; v_all jsonb; v_card integer; m record; v_actor text; v_by text; v_settlement bigint; v_max bigint; v_ids bigint[];
  v_posted integer := 0; v_closed integer := 0; v_amount numeric := 0; n_posted integer; n_closed integer; n_amount numeric; v_errors jsonb := '[]'::jsonb;
BEGIN
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_cards FROM unnest(p_card_ids) x;
  IF coalesce(cardinality(v_cards), 0) = 0 THEN RAISE EXCEPTION 'Choose at least one file' USING ERRCODE = '23514'; END IF;
  IF cardinality(v_cards) > 20 THEN RAISE EXCEPTION 'At most 20 files at a time' USING ERRCODE = '23514'; END IF;
  FOREACH v_card IN ARRAY v_cards LOOP PERFORM pg_advisory_xact_lock(883421, v_card); END LOOP;
  IF p_auto THEN
    v_actor := 'payment-inbox-auto@system'; v_by := 'Automatic (6 am)';
    PERFORM set_config('bodyshop.insurance_recon_defer', '1', true);
  ELSE
    SELECT a.actor_email, a.actor_email INTO v_actor, v_by FROM public._bodyshop_settlement_actor() a;
  END IF;
  -- Read in full first: the posting below changes what the query reads.
  SELECT coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('pay_key', r.pay_key)), '[]'::jsonb) INTO v_all
    FROM public._payment_inbox_clear_matches() c JOIN public._payment_inbox_disbursement_rows() r ON r.event_id = c.event_id
   WHERE c.card_id = ANY (v_cards);
  FOREACH v_card IN ARRAY v_cards LOOP
    n_posted := 0; n_closed := 0; n_amount := 0;
    BEGIN
      FOR m IN SELECT * FROM jsonb_to_recordset(v_all) AS x(event_id bigint, card_id integer, what text, main_amount numeric, gst_amount numeric,
                 tds_amount numeric, paid_on date, utr text, why text, pay_key text)
               WHERE x.card_id = v_card ORDER BY x.what DESC, x.event_id LOOP
        IF m.what = 'on_file' THEN
          INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, note, created_by)
          VALUES (m.pay_key, m.event_id, 'on_file', v_card, 'Clear match: ' || m.why, v_by);
          n_closed := n_closed + 1;
        ELSE
          SELECT coalesce(max(l.id), 0) INTO v_max FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = v_card;
          IF p_auto THEN  -- no signed-in user: the same lines that add_bodyshop_settlement_line writes
            v_settlement := public._bodyshop_ensure_settlement(v_card);
            INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, txn_date, reference, remarks, actor_email)
            SELECT v_settlement, v_card, 'insurance', 'do_component', c.component, round(c.amount, 2), m.paid_on, m.utr, 'Payment Inbox · Clear match: ' || m.why, v_actor
              FROM (VALUES (1, 'MAIN', m.main_amount), (2, 'GST', m.gst_amount), (3, 'TDS', m.tds_amount)) c(n, component, amount)
             WHERE c.amount > 0 ORDER BY c.n;
            UPDATE public.bodyshop_settlements SET do_not_received = false, updated_by = v_actor WHERE id = v_settlement;
            PERFORM public.recalc_bodyshop_settlement(v_settlement);
          ELSE
            PERFORM public.add_bodyshop_settlement_line(
              p_repair_card_id := v_card, p_txn_date := m.paid_on, p_reference := m.utr, p_remarks := 'Payment Inbox · Clear match: ' || m.why,
              p_main_amount := m.main_amount, p_gst_amount := m.gst_amount, p_tds_amount := m.tds_amount);
          END IF;
          SELECT array_agg(l.id ORDER BY l.id) INTO v_ids FROM public.bodyshop_settlement_lines l
           WHERE l.repair_card_id = v_card AND l.id > v_max AND l.party = 'insurance' AND l.line_type = 'do_component'
             AND l.actor_email IS NOT DISTINCT FROM v_actor AND l.import_row_token IS NULL;
          IF v_ids IS NULL THEN RAISE EXCEPTION 'The payment was not saved'; END IF;
          INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, line_ids, main_amount, gst_amount, tds_amount, note, created_by)
          VALUES (m.pay_key, m.event_id, 'posted', v_card, v_ids, m.main_amount, m.gst_amount, m.tds_amount, 'Clear match: ' || m.why, v_by);
          n_posted := n_posted + 1; n_amount := n_amount + m.main_amount + m.gst_amount + m.tds_amount;
        END IF;
      END LOOP;
      v_posted := v_posted + n_posted; v_closed := v_closed + n_closed; v_amount := v_amount + n_amount;
    EXCEPTION WHEN others THEN  -- only this file is taken back
      IF SQLSTATE IN ('57014', '55P03', '40P01') THEN RAISE; END IF;
      v_errors := v_errors || jsonb_build_object('card_id', v_card, 'message', left(SQLERRM, 200));
    END;
  END LOOP;
  RETURN jsonb_build_object('posted', v_posted, 'on_file', v_closed, 'amount', v_amount, 'errors', v_errors);
END $function$;

CREATE OR REPLACE PROCEDURE public.payment_inbox_auto_post()
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  v_from timestamptz := clock_timestamp(); v_cards integer[]; i integer := 1; r jsonb; v_err text;
  v_sum jsonb := '{"posted": 0, "on_file": 0, "amount": 0, "errors": []}'::jsonb;
BEGIN
  IF (SELECT s.value FROM public.insurance_recon_settings s WHERE s.key = 'payment_inbox_auto_post') IS DISTINCT FROM 'on' THEN RETURN; END IF;
  SELECT array_agg(z.card_id ORDER BY z.amt DESC, z.card_id) INTO v_cards
    FROM (SELECT m.card_id, sum(m.main_amount + m.gst_amount + m.tds_amount) AS amt FROM public._payment_inbox_clear_matches() m GROUP BY 1) z;
  WHILE i <= coalesce(cardinality(v_cards), 0) AND clock_timestamp() < v_from + interval '90 seconds' LOOP
    v_err := NULL;
    BEGIN
      r := public._payment_inbox_apply_clear(v_cards[i:i + 14], true);
    EXCEPTION WHEN others THEN
      v_err := left(SQLERRM, 200);
    END;
    IF v_err IS NULL THEN
      v_sum := jsonb_build_object('posted', (v_sum->>'posted')::int + (r->>'posted')::int, 'on_file', (v_sum->>'on_file')::int + (r->>'on_file')::int,
        'amount', (v_sum->>'amount')::numeric + (r->>'amount')::numeric, 'errors', (v_sum->'errors') || (r->'errors'));
    ELSE
      v_sum := jsonb_set(v_sum, '{errors}', (v_sum->'errors') || jsonb_build_object('cards', v_cards[i:i + 14], 'message', v_err));
    END IF;
    COMMIT;
    i := i + 15;
  END LOOP;
  INSERT INTO public.insurance_recon_settings AS s (key, value, updated_at)
  VALUES ('payment_inbox_auto_post_last', (v_sum || jsonb_build_object('at', v_from, 'files', coalesce(cardinality(v_cards), 0),
          'files_left', greatest(coalesce(cardinality(v_cards), 0) - i + 1, 0)))::text, now())
  ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
END $procedure$;

CREATE OR REPLACE FUNCTION public.payment_inbox_clear_matches()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT coalesce(jsonb_agg(z.j ORDER BY z.amt DESC, z.card_id), '[]'::jsonb) INTO v FROM (
    SELECT m.card_id, sum(m.main_amount + m.gst_amount + m.tds_amount) AS amt,
           jsonb_build_object('card', public._payment_inbox_card_json(m.card_id), 'amount', sum(m.main_amount + m.gst_amount + m.tds_amount),
             'items', jsonb_agg(jsonb_build_object('event_id', m.event_id, 'what', m.what, 'main', m.main_amount, 'gst', m.gst_amount, 'tds', m.tds_amount,
               'paid_on', m.paid_on, 'utr', m.utr, 'sure', m.sure, 'why', m.why, 'insurer', e.insurer, 'claim_no', e.claim_raw, 'vehicle', e.vehicle)
               ORDER BY m.what DESC, m.event_id)) AS j
      FROM public._payment_inbox_clear_matches() m JOIN public.insurance_recon_events e ON e.id = m.event_id
     GROUP BY m.card_id) z;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public._payment_inbox_fingerprint(p_list text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE v text;
BEGIN
  -- the list functions themselves, so that a new version is never served from an old copy
  SELECT concat_ws(':', count(*), sum(hashint8(p.xmin::text::bigint))) INTO v
    FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE '\_payment\_inbox%';

  IF p_list IN ('do', 'disbursements') THEN
    RETURN concat_ws('|', v,
      (SELECT concat_ws(':', count(*), sum(hashint8(e.xmin::text::bigint))) FROM public.insurance_recon_events e),
      (SELECT concat_ws(':', count(*), sum(hashint8(a.xmin::text::bigint))) FROM public.insurance_recon_insurer_aliases a),
      (SELECT concat_ws(':', count(*), sum(hashtextextended(row(k.match_key, k.repair_card_id)::text, 0)))
         FROM public.insurance_recon_claim_status k WHERE k.repair_card_id IS NOT NULL),
      (SELECT concat_ws(':', count(*), sum(hashtextextended(row(c.id, c.reg_number, c.claim_intimation_no, c.insurance_company, c.received_at,
                c.created_at, c.do_amount, coalesce(c.overall_status, '') = 'cancelled')::text, 0))) FROM public.bodyshop_repair_cards c),
      (SELECT concat_ws(':', count(*), sum(hashint8(x.xmin::text::bigint))) FROM public.payment_inbox_do_actions x),
      CASE WHEN p_list = 'do' THEN
        (SELECT concat_ws(':', count(*), sum(hashtextextended(row(s.repair_card_id, s.invoice_account, s.do_amount)::text, 0)))
           FROM public.bodyshop_settlements s)
      ELSE concat_ws('|',
        (SELECT concat_ws(':', count(*), sum(hashtextextended(row(s.repair_card_id, s.invoice_account, s.do_amount, s.do_payment_status,
                  s.insurance_due_amount)::text, 0))) FROM public.bodyshop_settlements s),
        (SELECT concat_ws(':', count(*), sum(hashint8(l.xmin::text::bigint))) FROM public.bodyshop_settlement_lines l),
        (SELECT concat_ws(':', count(*), sum(hashint8(d.xmin::text::bigint))) FROM public.payment_inbox_disbursement_actions d))
      END);
  END IF;

  -- payments, entries
  RETURN concat_ws('|', v,
    (SELECT concat_ws(':', count(*), sum(hashint8(p.xmin::text::bigint))) FROM public.payment_inbox_payments p),
    (SELECT concat_ws(':', count(*), sum(hashint8(k.xmin::text::bigint))) FROM public.payment_inbox_payment_links k),
    (SELECT concat_ws(':', count(*), sum(hashint8(l.xmin::text::bigint))) FROM public.bodyshop_settlement_lines l),
    (SELECT concat_ws(':', count(*), sum(hashint8(m.xmin::text::bigint))) FROM public.accounts_mechanical_payment_lines m),
    (SELECT concat_ws(':', count(*), sum(hashint8(r.xmin::text::bigint))) FROM public.branch_desk_receipts r),
    (SELECT concat_ws(':', count(*), sum(hashint8(b.xmin::text::bigint))) FROM public.branch_desk_bills b),
    (SELECT concat_ws(':', count(*), sum(hashtextextended(row(i.reception_entry_id, i.jc_number, i.invoice_number, i.invoice_date, i.billed_amount,
              i.no_charge_reason)::text, 0))) FROM public.accounts_mechanical_invoices i),
    (SELECT concat_ws(':', count(*), sum(hashtextextended(row(e.id, e.jc_number, e.reg_number, e.owner_name, e.owner_phone)::text, 0)))
       FROM public.service_reception_entries e),
    (SELECT concat_ws(':', count(*), sum(hashtextextended(row(c.id, c.job_card_no, c.reg_number, c.customer_name, c.customer_phone,
              c.insurance_company, c.claim_intimation_no, c.step, c.received_at, c.created_at, c.billed_amount, c.do_amount,
              c.overall_status)::text, 0))) FROM public.bodyshop_repair_cards c),
    (SELECT concat_ws(':', count(*), sum(hashtextextended(row(s.id, s.repair_card_id, s.invoice_number, s.invoice_date, s.invoice_amount, s.do_amount,
              s.customer_settlement_kind, s.customer_remaining_amount)::text, 0))) FROM public.bodyshop_settlements s));
END $function$;

CREATE OR REPLACE FUNCTION public.payment_inbox_mail(p_event_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
END $function$;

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

DROP FUNCTION public._payment_inbox_disbursement_rows(boolean), public._payment_inbox_clear_matches(boolean), public._payment_inbox_mail_files(text),
  public.payment_inbox_attachment_begin(), public.payment_inbox_attachment_claim(text, text[], integer), public.payment_inbox_attachment_save(text, jsonb, jsonb, text),
  public.payment_inbox_attachment_end(jsonb), public.payment_inbox_attachment_tick(), public._payment_inbox_file_keep(bigint),
  public._payment_inbox_file_payments(jsonb, text), public._payment_inbox_file_date(text), public._payment_inbox_file_num(text);
DROP TABLE public.payment_inbox_attachment_payments, public.payment_inbox_attachments, public.payment_inbox_attachment_mails, public.payment_inbox_attachment_state;
COMMIT;
