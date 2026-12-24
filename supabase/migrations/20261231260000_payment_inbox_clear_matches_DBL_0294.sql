-- DBL-0294. Payment Inbox, Disbursements: find the insurer payments that match a file without doubt and post them together.
-- A match needs the claim no., the car no. and the insurer to agree, and the amount to fit the DO of the file.
-- Where the claim no. is of another kind or mistyped, the amount must be exactly what is left. Everything else stays for a person.
-- Nothing runs by itself: automatic posting is suspended by the owner (DBL-0277). An Accounts user starts it and can undo each entry.
-- Rollback: supabase/sql_checks/rollback/20261231260000_payment_inbox_clear_matches_rollback_DBL_0294.sql

BEGIN;

CREATE OR REPLACE FUNCTION public._payment_inbox_clear_matches()
RETURNS TABLE (event_id bigint, card_id integer, what text, main_amount numeric, gst_amount numeric, tds_amount numeric,
               paid_on date, utr text, sure boolean, state text, why text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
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

REVOKE ALL ON FUNCTION public._payment_inbox_clear_matches() FROM PUBLIC, anon, authenticated;

-- The clear matches, one entry per file, for a person to look at.
CREATE OR REPLACE FUNCTION public.payment_inbox_clear_matches()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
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
REVOKE ALL ON FUNCTION public.payment_inbox_clear_matches() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payment_inbox_clear_matches() TO authenticated;

-- Applies them for the chosen files, all or nothing per file. Everything is worked out again here,
-- so a file that changed meanwhile is left alone. Started by a person: no cron calls this (DBL-0277).
CREATE OR REPLACE FUNCTION public.payment_inbox_apply_clear_matches(p_card_ids integer[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET row_security TO 'off' AS $function$
DECLARE
  v_cards integer[]; v_all jsonb; v_card integer; m record; v_actor text; v_max bigint; v_ids bigint[];
  v_posted integer := 0; v_closed integer := 0; v_amount numeric := 0; n_posted integer; n_closed integer; n_amount numeric; v_errors jsonb := '[]'::jsonb;
BEGIN
  PERFORM public._payment_inbox_require(true);
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_cards FROM unnest(p_card_ids) x;
  IF coalesce(cardinality(v_cards), 0) = 0 THEN RAISE EXCEPTION 'Choose at least one file' USING ERRCODE = '23514'; END IF;
  IF cardinality(v_cards) > 20 THEN RAISE EXCEPTION 'At most 20 files at a time' USING ERRCODE = '23514'; END IF;
  FOREACH v_card IN ARRAY v_cards LOOP PERFORM pg_advisory_xact_lock(883421, v_card); END LOOP;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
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
          VALUES (m.pay_key, m.event_id, 'on_file', v_card, 'Clear match: ' || m.why, v_actor);
          n_closed := n_closed + 1;
        ELSE
          SELECT coalesce(max(l.id), 0) INTO v_max FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = v_card;
          PERFORM public.add_bodyshop_settlement_line(
            p_repair_card_id := v_card, p_txn_date := m.paid_on, p_reference := m.utr, p_remarks := 'Payment Inbox · Clear match: ' || m.why,
            p_main_amount := m.main_amount, p_gst_amount := m.gst_amount, p_tds_amount := m.tds_amount);
          SELECT array_agg(l.id ORDER BY l.id) INTO v_ids FROM public.bodyshop_settlement_lines l
           WHERE l.repair_card_id = v_card AND l.id > v_max AND l.party = 'insurance' AND l.line_type = 'do_component'
             AND l.actor_email IS NOT DISTINCT FROM v_actor AND l.import_row_token IS NULL;
          IF v_ids IS NULL THEN RAISE EXCEPTION 'The payment was not saved'; END IF;
          INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, line_ids, main_amount, gst_amount, tds_amount, note, created_by)
          VALUES (m.pay_key, m.event_id, 'posted', v_card, v_ids, m.main_amount, m.gst_amount, m.tds_amount, 'Clear match: ' || m.why, v_actor);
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
REVOKE ALL ON FUNCTION public.payment_inbox_apply_clear_matches(integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payment_inbox_apply_clear_matches(integer[]) TO authenticated;

COMMIT;
