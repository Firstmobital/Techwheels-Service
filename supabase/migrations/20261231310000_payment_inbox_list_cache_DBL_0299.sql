-- DBL-0299 — Payment Inbox: every tab reads a saved list, rebuilt only when its data has changed.
-- Before: Disbursements re-matched every payment mail on each open (about 2 s of database work), and payment_inbox_sync_tick
-- rebuilt the whole DO list every minute even when nothing had changed.
-- Now: each list is saved with a fingerprint of the data it was made from. A read compares the fingerprint first, so a payment
-- that was posted, undone, linked or reversed (here or on another screen) is never shown from an old copy.
-- Money actions (post, undo, apply, link, verify, auto-post) still read live data. None of them is changed here.
-- payment_inbox_do_list_cache is no longer used. It is kept so that the rollback works at once.
-- Rollback: supabase/sql_checks/rollback/20261231310000_payment_inbox_list_cache_rollback_DBL_0299.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.payment_inbox_list_cache (
  key text PRIMARY KEY,
  fingerprint text NOT NULL,
  rows jsonb NOT NULL,
  refreshed_at timestamptz NOT NULL,
  used_at timestamptz
);
ALTER TABLE public.payment_inbox_list_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.payment_inbox_list_cache FROM PUBLIC, anon, authenticated;

-- What a list depends on, in short. Tables that change often for other reasons are read by the needed columns only;
-- for the others xmin is enough: it is new after every insert or update, and the count shows a delete.
-- A column added to a list's query must be added here too.
CREATE OR REPLACE FUNCTION public._payment_inbox_fingerprint(p_list text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET row_security TO 'off' AS $function$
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
REVOKE ALL ON FUNCTION public._payment_inbox_fingerprint(text) FROM PUBLIC, anon, authenticated;

-- The two UPI / card lists, as before (DBL-0265), without the parts that differ by user or by minute.
CREATE OR REPLACE FUNCTION public._payment_inbox_payments_page(p_state text DEFAULT 'open'::text, p_method text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  WITH s AS MATERIALIZED (
    SELECT p.*, r.state, r.link_id, r.used_kind, r.used_id, r.used_by, r.used_at, r.conflict, public._payment_inbox_payment_phone(p) AS phone10
      FROM public.payment_inbox_payments p JOIN public._payment_inbox_payment_rows() r ON r.id = p.id
     WHERE r.state <> 'sales'
       AND (p_method IS NULL OR (p_method = 'card') = (p.method = 'CARD'))
       AND (v_q IS NULL OR position(v_q in lower(concat_ws(' ', p.reference_no, p.source_ref, p.payer_name, p.payer_vpa, p.payer_phone, p.masked_card, p.auth_code, p.amount, p.terminal_id))) > 0)
  ), pg AS MATERIALIZED (
    SELECT * FROM s WHERE p_state = 'all' OR state = p_state ORDER BY received_at DESC, id
     LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)
  ), dues AS MATERIALIZED (
    SELECT * FROM public._payment_inbox_dues()
  ), sug AS (
    SELECT pg.id AS pid, d.kind, d.id AS tid, ph.v AS by_phone, am.v AS by_amount, nm.v AS by_name,
           ph.v::int * 60 + am.v::int * 35 + nm.v::int * 25
             + (d.invoice_date IS NOT NULL AND abs(d.invoice_date - (pg.received_at AT TIME ZONE 'Asia/Kolkata')::date) <= 5)::int * 5 AS score
      FROM pg JOIN dues d ON pg.state = 'open' AND (abs(d.due - pg.amount) <= 1 OR (pg.phone10 IS NOT NULL AND d.phone = pg.phone10))
      CROSS JOIN LATERAL (SELECT coalesce(pg.phone10 = d.phone, false) AS v) ph
      CROSS JOIN LATERAL (SELECT abs(d.due - pg.amount) <= 1 AS v) am
      CROSS JOIN LATERAL (SELECT coalesce(pg.payer_name ~ '[A-Za-z]{3}' AND similarity(lower(pg.payer_name), lower(d.customer_name)) >= 0.45, false) AS v) nm
     -- An equal amount alone means something only near the invoice day.
     WHERE ph.v OR nm.v OR (d.invoice_date IS NOT NULL AND abs(d.invoice_date - (pg.received_at AT TIME ZONE 'Asia/Kolkata')::date) <= 5)
  ), top AS (
    SELECT DISTINCT ON (pid) *, count(*) OVER (PARTITION BY pid) AS n FROM sug ORDER BY pid, score DESC, tid DESC
  ), ent AS (  -- the same money, already typed on the desk
    SELECT DISTINCT ON (pg.id) pg.id AS pid, e.kind, e.line_id, count(*) OVER (PARTITION BY pg.id) AS n, ph.v AS by_phone, nm.v AS by_name,
           e.paid_on = (pg.received_at AT TIME ZONE 'Asia/Kolkata')::date AS same_day
      FROM pg JOIN public._payment_inbox_desk_entries() e ON pg.state = 'open' AND e.state <> 'verified' AND (e.mode = 'card') = (pg.method = 'CARD')
           AND abs(e.amount - pg.amount) <= 1 AND abs(e.paid_on - (pg.received_at AT TIME ZONE 'Asia/Kolkata')::date) <= 3
      CROSS JOIN LATERAL (SELECT coalesce(pg.phone10 = e.phone, false) AS v) ph
      CROSS JOIN LATERAL (SELECT coalesce(pg.payer_name ~ '[A-Za-z]{3}' AND similarity(lower(pg.payer_name), lower(e.customer_name)) >= 0.45, false) AS v) nm
     ORDER BY pg.id, ph.v DESC, nm.v DESC, abs(e.paid_on - (pg.received_at AT TIME ZONE 'Asia/Kolkata')::date), e.line_id DESC
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM s WHERE p_state = 'all' OR state = p_state),
    'counts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, count(*) n FROM s GROUP BY state) z),
    'amounts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, sum(amount) n FROM s GROUP BY state) z),
    'latest', (SELECT jsonb_build_object('upi', max(received_at) FILTER (WHERE method IS DISTINCT FROM 'CARD'), 'card', max(received_at) FILTER (WHERE method = 'CARD')) FROM public.payment_inbox_payments),
    'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', pg.id, 'source', pg.source, 'method', pg.method, 'reference_no', pg.reference_no, 'source_ref', pg.source_ref, 'amount', pg.amount,
        'received_at', pg.received_at, 'payer_name', pg.payer_name, 'payer_vpa', pg.payer_vpa, 'payer_phone', pg.phone10, 'masked_card', pg.masked_card,
        'card_network', pg.card_network, 'auth_code', pg.auth_code, 'terminal_id', pg.terminal_id, 'state', pg.state, 'link_id', pg.link_id,
        'used_by', pg.used_by, 'used_at', pg.used_at, 'conflict', pg.conflict, 'ignore_reason', pg.ignore_reason,
        'used', CASE WHEN pg.used_id IS NOT NULL THEN public._payment_inbox_target_json(pg.used_kind, pg.used_id) END,
        'link_posted', (SELECT k.posted_line FROM public.payment_inbox_payment_links k WHERE k.id = pg.link_id),
        'entry', CASE WHEN x.pid IS NOT NULL THEN public._payment_inbox_entry_json(x.kind, x.line_id)
            || jsonb_build_object('others', x.n - 1, 'reasons', to_jsonb(array_remove(ARRAY['Amount', CASE WHEN x.same_day THEN 'Date' END,
                 CASE WHEN x.by_phone THEN 'Phone' END, CASE WHEN x.by_name THEN 'Name' END], NULL))) END,
        'suggestion', CASE WHEN t.pid IS NOT NULL THEN public._payment_inbox_target_json(t.kind, t.tid)
            || jsonb_build_object('score', t.score, 'others', t.n - 1, 'reasons', to_jsonb(array_remove(ARRAY[
                 CASE WHEN t.by_phone THEN 'Phone' END, CASE WHEN t.by_name THEN 'Name' END, CASE WHEN t.by_amount THEN 'Amount' END], NULL))) END)
        ORDER BY pg.received_at DESC, pg.id), '[]'::jsonb) FROM pg LEFT JOIN top t ON t.pid = pg.id LEFT JOIN ent x ON x.pid = pg.id)) INTO v;
  RETURN v;
END $function$;
REVOKE ALL ON FUNCTION public._payment_inbox_payments_page(text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._payment_inbox_entries_page(p_state text DEFAULT 'open'::text, p_method text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  WITH s AS MATERIALIZED (
    SELECT e.* FROM public._payment_inbox_desk_entries() e
     WHERE (p_method IS NULL OR e.mode = p_method)
       AND (v_q IS NULL OR position(v_q in lower(concat_ws(' ', e.reference, e.job_card_no, e.reg_number, e.customer_name, e.phone, e.invoice_number, e.amount, e.entered_by))) > 0)
  ), pg AS MATERIALIZED (
    SELECT * FROM s WHERE p_state = 'all' OR state = p_state ORDER BY paid_on DESC, entered_at DESC, line_id DESC
     LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)
  ), pay AS MATERIALIZED (
    SELECT p.*, public._payment_inbox_payment_phone(p) AS phone10, (p.received_at AT TIME ZONE 'Asia/Kolkata')::date AS d
      FROM public.payment_inbox_payments p JOIN public._payment_inbox_payment_rows() r ON r.id = p.id WHERE r.state = 'open'
  ), sug AS (
    SELECT DISTINCT ON (pg.kind, pg.line_id) pg.kind, pg.line_id, pay.id, count(*) OVER (PARTITION BY pg.kind, pg.line_id) AS n, ph.v AS by_phone, nm.v AS by_name, pay.d = pg.paid_on AS same_day
      FROM pg JOIN pay ON pg.state <> 'verified' AND (pg.mode = 'card') = (pay.method = 'CARD') AND abs(pay.amount - pg.amount) <= 1 AND abs(pay.d - pg.paid_on) <= 3
      CROSS JOIN LATERAL (SELECT coalesce(pay.phone10 = pg.phone, false) AS v) ph
      CROSS JOIN LATERAL (SELECT coalesce(pay.payer_name ~ '[A-Za-z]{3}' AND similarity(lower(pay.payer_name), lower(pg.customer_name)) >= 0.45, false) AS v) nm
     ORDER BY pg.kind, pg.line_id, ph.v DESC, nm.v DESC, abs(pay.d - pg.paid_on), pay.received_at DESC
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM s WHERE p_state = 'all' OR state = p_state),
    'counts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, count(*) n FROM s GROUP BY state) z),
    'amounts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, sum(amount) n FROM s GROUP BY state) z),
    'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', pg.kind, 'line_id', pg.line_id, 'mode', pg.mode, 'amount', pg.amount, 'paid_on', pg.paid_on,
        'reference', pg.reference, 'entered_by', pg.entered_by, 'entered_at', pg.entered_at, 'state', pg.state, 'link_id', pg.link_id, 'posted_here', pg.posted_here,
        'file', jsonb_build_object('kind', pg.kind, 'id', pg.target_id, 'job_card_no', pg.job_card_no, 'reg_number', pg.reg_number, 'customer_name', pg.customer_name,
                                   'phone', pg.phone, 'invoice_number', pg.invoice_number),
        'payment', CASE WHEN pg.payment_id IS NOT NULL THEN public._payment_inbox_payment_json(pg.payment_id) END,
        'suggestion', CASE WHEN g.id IS NOT NULL THEN public._payment_inbox_payment_json(g.id) || jsonb_build_object('others', g.n - 1, 'reasons', to_jsonb(array_remove(ARRAY[
            'Amount', CASE WHEN g.same_day THEN 'Date' END, CASE WHEN g.by_phone THEN 'Phone' END, CASE WHEN g.by_name THEN 'Name' END], NULL))) END)
        ORDER BY pg.paid_on DESC, pg.entered_at DESC, pg.line_id DESC), '[]'::jsonb)
        FROM pg LEFT JOIN sug g ON g.kind = pg.kind AND g.line_id = pg.line_id)) INTO v;
  RETURN v;
END $function$;
REVOKE ALL ON FUNCTION public._payment_inbox_entries_page(text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;

-- The saved list, rebuilt first when its data has changed. One rebuild at a time: others wait for it and use its result.
-- A copy is also rebuilt after 30 minutes, for the old DMS job cards and insurer rules that the fingerprint does not read.
CREATE OR REPLACE FUNCTION public._payment_inbox_cached(p_list text, p_state text DEFAULT NULL, p_method text DEFAULT NULL, p_used boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET row_security TO 'off' AS $function$
DECLARE
  v_key text := concat_ws('|', p_list, p_state, CASE WHEN p_state IS NOT NULL THEN coalesce(p_method, 'both') END);
  v_fp text; v_rows jsonb; c public.payment_inbox_list_cache%ROWTYPE;
  -- For a moment after this migration the API still opens these reads as read-only: then nothing is saved.
  v_save boolean := current_setting('transaction_read_only') = 'off';
BEGIN
  FOR i IN 1..2 LOOP
    v_fp := public._payment_inbox_fingerprint(p_list);
    SELECT * INTO c FROM public.payment_inbox_list_cache x WHERE x.key = v_key;
    IF FOUND AND c.fingerprint = v_fp AND c.refreshed_at > clock_timestamp() - interval '30 minutes' THEN
      IF v_save AND p_used AND (c.used_at IS NULL OR c.used_at < clock_timestamp() - interval '5 minutes') THEN
        UPDATE public.payment_inbox_list_cache x SET used_at = clock_timestamp() WHERE x.key = v_key;
      END IF;
      RETURN c.rows;
    END IF;
    IF i = 1 THEN PERFORM pg_advisory_xact_lock(883431, hashtext(v_key)); END IF;
  END LOOP;

  -- One statement, so the fingerprint and the rows are of the same moment.
  IF p_list = 'do' THEN
    SELECT public._payment_inbox_fingerprint(p_list), (SELECT coalesce(jsonb_agg(to_jsonb(d)), '[]'::jsonb) FROM public._payment_inbox_do_rows() d) INTO v_fp, v_rows;
  ELSIF p_list = 'disbursements' THEN
    SELECT public._payment_inbox_fingerprint(p_list), (SELECT coalesce(jsonb_agg(to_jsonb(d)), '[]'::jsonb) FROM public._payment_inbox_disbursement_rows() d) INTO v_fp, v_rows;
  ELSIF p_list = 'payments' THEN
    SELECT public._payment_inbox_fingerprint(p_list), public._payment_inbox_payments_page(p_state, p_method, NULL, 50, 0) INTO v_fp, v_rows;
  ELSIF p_list = 'entries' THEN
    SELECT public._payment_inbox_fingerprint(p_list), public._payment_inbox_entries_page(p_state, p_method, NULL, 50, 0) INTO v_fp, v_rows;
  ELSE
    RAISE EXCEPTION 'unknown list %', p_list;
  END IF;

  IF NOT v_save THEN RETURN v_rows; END IF;
  INSERT INTO public.payment_inbox_list_cache AS x (key, fingerprint, rows, refreshed_at, used_at)
  VALUES (v_key, v_fp, v_rows, clock_timestamp(), CASE WHEN p_used THEN clock_timestamp() END)
  ON CONFLICT (key) DO UPDATE SET fingerprint = excluded.fingerprint, rows = excluded.rows, refreshed_at = excluded.refreshed_at,
    used_at = coalesce(excluded.used_at, x.used_at);
  RETURN v_rows;
END $function$;
REVOKE ALL ON FUNCTION public._payment_inbox_cached(text, text, text, boolean) FROM PUBLIC, anon, authenticated;

-- Each minute: rebuild the two mail lists only if somebody used them in the last 15 minutes and their data has changed.
CREATE OR REPLACE FUNCTION public._payment_inbox_warm()
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET row_security TO 'off' AS $function$
DECLARE v_list text;
BEGIN
  FOR v_list IN SELECT x.key FROM public.payment_inbox_list_cache x
                 WHERE x.key IN ('do', 'disbursements') AND x.used_at > now() - interval '15 minutes' ORDER BY x.key LOOP
    BEGIN
      PERFORM public._payment_inbox_cached(v_list, p_used := false);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'payment inbox list % was not refreshed: %', v_list, SQLERRM;
    END;
  END LOOP;
END $function$;
REVOKE ALL ON FUNCTION public._payment_inbox_warm() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.payment_inbox_list_payments(p_state text DEFAULT 'open'::text, p_method text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'extensions', 'pg_temp' AS $function$
DECLARE v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  -- Only the first page without a search is saved: a fixed, small number of copies.
  IF nullif(btrim(p_search), '') IS NULL AND p_limit = 50 AND p_offset = 0
     AND p_state IN ('open', 'matched', 'ignored', 'all') AND (p_method IS NULL OR p_method IN ('upi', 'card')) THEN
    v := public._payment_inbox_cached('payments', p_state, p_method);
  ELSE
    v := public._payment_inbox_payments_page(p_state, p_method, p_search, p_limit, p_offset);
  END IF;
  RETURN v || jsonb_build_object('can_modify', public.accounts_can_modify(),
    'sync', (SELECT jsonb_build_object('last_ok_at', last_ok_at, 'last_error', last_error) FROM public.payment_inbox_sync_state));
END $function$;

CREATE OR REPLACE FUNCTION public.payment_inbox_list_entries(p_state text DEFAULT 'open'::text, p_method text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'extensions', 'pg_temp' AS $function$
DECLARE v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  -- Only the first page without a search is saved: a fixed, small number of copies.
  IF nullif(btrim(p_search), '') IS NULL AND p_limit = 50 AND p_offset = 0
     AND p_state IN ('open', 'verified', 'before', 'all') AND (p_method IS NULL OR p_method IN ('upi', 'card')) THEN
    v := public._payment_inbox_cached('entries', p_state, p_method);
  ELSE
    v := public._payment_inbox_entries_page(p_state, p_method, p_search, p_limit, p_offset);
  END IF;
  RETURN v || jsonb_build_object('can_modify', public.accounts_can_modify());
END $function$;

-- As DBL-0264, reading the saved rows. The file's name, number and amounts are still read live.
CREATE OR REPLACE FUNCTION public.payment_inbox_list_disbursements(p_state text DEFAULT 'all'::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_checks boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb; v_rows jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  v_rows := public._payment_inbox_cached('disbursements');
  WITH r AS MATERIALIZED (
    SELECT d.event_id, d.insurer, d.claim_no, d.vehicle, d.net_amount, d.gst_amount, d.tds_amount, d.utr, d.paid_on, d.mail_at, d.subject,
           d.mail_url, d.is_batch, d.card_id, CASE WHEN d.state = 'check' AND NOT p_checks THEN 'not_posted' ELSE d.state END AS state,
           d.main_part, d.gst_part, d.tds_part, d.gst_separate, d.posted_amount, d.action_id, d.action, d.action_by,
           c.job_card_no, c.customer_name, c.reg_number FROM jsonb_to_recordset(v_rows) AS d(
        event_id bigint, insurer text, claim_no text, vehicle text, net_amount numeric, gst_amount numeric, tds_amount numeric, utr text,
        paid_on date, mail_at timestamptz, subject text, mail_url text, is_batch boolean, card_id integer, state text, pay_key text,
        main_part numeric, gst_part numeric, tds_part numeric, gst_separate boolean, posted_amount numeric, action_id bigint, action text, action_by text)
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
END $function$;

-- As the live version of DBL-0276 / DBL-0293, reading the saved rows, also for a search.
CREATE OR REPLACE FUNCTION public.payment_inbox_list_dos(p_state text DEFAULT 'to_apply'::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_include_aggregates boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_q text := lower(nullif(btrim(p_search), ''));
  v jsonb;
  v_rows jsonb;
  v_lim integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_off integer := greatest(coalesce(p_offset, 0), 0);
BEGIN
  PERFORM public._payment_inbox_require(false);

  v_rows := public._payment_inbox_cached('do');

  WITH r AS MATERIALIZED (
    SELECT d.*, c.job_card_no, c.customer_name, c.reg_number
    FROM jsonb_to_recordset(v_rows) AS d(
      do_key text, event_id bigint, insurer text, claim_no text, claim_norm text, vehicle text, reg_norm text, amount numeric,
      amount_tier integer, mail_at timestamptz, subject text, mail_url text, mail_count integer, card_id integer, match_score integer,
      card_do numeric, action_id bigint, action text, state text, old_job jsonb, mail_dated boolean)
    LEFT JOIN public.bodyshop_repair_cards c ON c.id = d.card_id
  ), s AS (
    SELECT * FROM r
    WHERE v_q IS NULL
       OR position(v_q in lower(concat_ws(
            ' ', insurer, claim_no, claim_norm, vehicle, reg_norm, subject, amount,
            job_card_no, customer_name, reg_number))) > 0
  ), pg AS (
    SELECT * FROM s WHERE p_state = 'all' OR state = p_state
    ORDER BY mail_at DESC, event_id DESC
    LIMIT v_lim OFFSET v_off
  )
  SELECT jsonb_build_object(
    'can_modify', public.accounts_can_modify(),
    'total', CASE WHEN p_include_aggregates THEN (SELECT count(*)::bigint FROM s WHERE p_state = 'all' OR state = p_state) ELSE NULL::bigint END,
    'counts', CASE WHEN p_include_aggregates THEN (
      SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, count(*) n FROM s GROUP BY state) z
    ) ELSE NULL::jsonb END,
    'amounts', CASE WHEN p_include_aggregates THEN (
      SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, sum(amount) n FROM s GROUP BY state) z
    ) ELSE NULL::jsonb END,
    'last_mail_at', (SELECT max(mail_at) FROM r),
    'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'do_key', do_key, 'event_id', event_id, 'insurer', insurer, 'claim_no', claim_no, 'vehicle', vehicle,
        'amount', amount, 'amount_tier', amount_tier, 'mail_at', mail_at, 'subject', subject, 'mail_url', mail_url,
        'mail_count', mail_count, 'match_score', match_score, 'action_id', action_id, 'state', state, 'old_job', nullif(old_job, 'null'::jsonb), 'mail_dated', mail_dated,
        'card', CASE WHEN card_id IS NOT NULL THEN public._payment_inbox_card_json(card_id) END)
        ORDER BY mail_at DESC, event_id DESC), '[]'::jsonb) FROM pg)
  ) INTO v;
  RETURN v;
END;
$function$;

-- As DBL-0276; only the last step is new: no rebuild of the DO list when nothing has changed.
CREATE OR REPLACE FUNCTION public.payment_inbox_sync_tick()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  st public.payment_inbox_sync_state%ROWTYPE;
  r record;
  v_n integer := 0;
  v_max timestamptz;
  v_url text; v_key text; v_token text;
BEGIN
  SELECT * INTO st FROM public.payment_inbox_sync_state WHERE id = 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;

  IF st.request_id IS NOT NULL THEN
    SELECT h.status_code, h.content, h.error_msg, h.timed_out INTO r FROM net._http_response h WHERE h.id = st.request_id;
    IF NOT FOUND THEN
      IF st.requested_at > now() - interval '2 minutes' THEN RETURN; END IF;
      st.last_error := 'no answer from the sales Payment Inbox'; st.last_error_at := now();
    ELSIF r.status_code = 200 THEN
      BEGIN
        WITH src AS (
          SELECT * FROM jsonb_to_recordset(r.content::jsonb) AS x(
            id uuid, source text, method text, status text, reference_no text, source_ref text, amount numeric,
            received_at timestamptz, payer_name text, payer_vpa text, payer_phone text, masked_card text,
            card_network text, auth_code text, terminal_id text, updated_at timestamptz)
        ), up AS (
          INSERT INTO public.payment_inbox_payments AS p (id, source, method, inbox_status, reference_no, source_ref, amount,
            received_at, payer_name, payer_vpa, payer_phone, masked_card, card_network, auth_code, terminal_id, inbox_updated_at)
          SELECT id, source, method, status, reference_no, source_ref, amount, received_at, payer_name, payer_vpa,
                 payer_phone, masked_card, card_network, auth_code, terminal_id, updated_at
            FROM src
          ON CONFLICT (id) DO UPDATE SET
            source = excluded.source, method = excluded.method, inbox_status = excluded.inbox_status,
            reference_no = excluded.reference_no, source_ref = excluded.source_ref, amount = excluded.amount,
            received_at = excluded.received_at, payer_name = excluded.payer_name, payer_vpa = excluded.payer_vpa,
            payer_phone = excluded.payer_phone, masked_card = excluded.masked_card, card_network = excluded.card_network,
            auth_code = excluded.auth_code, terminal_id = excluded.terminal_id,
            inbox_updated_at = excluded.inbox_updated_at, synced_at = now()
          WHERE p.inbox_updated_at IS DISTINCT FROM excluded.inbox_updated_at
        )
        SELECT count(*), max(updated_at) INTO v_n, v_max FROM src;
        st.cursor_at := CASE WHEN v_max IS NULL THEN st.cursor_at
                             WHEN v_n >= 1000 THEN v_max
                             ELSE greatest(st.cursor_at, v_max - interval '2 minutes') END;
        st.last_ok_at := now(); st.last_error := NULL; st.last_error_at := NULL;
      EXCEPTION WHEN others THEN
        st.last_error := left('could not save: ' || SQLERRM, 300); st.last_error_at := now();
      END;
    ELSE
      st.last_error := left(coalesce(r.error_msg, 'sales Payment Inbox answered ' || coalesce(r.status_code::text, 'nothing')), 300);
      st.last_error_at := now();
    END IF;
  END IF;

  SELECT max(decrypted_secret) FILTER (WHERE name = 'payment_inbox_url'),
         max(decrypted_secret) FILTER (WHERE name = 'payment_inbox_apikey'),
         max(decrypted_secret) FILTER (WHERE name = 'payment_inbox_token')
    INTO v_url, v_key, v_token
    FROM vault.decrypted_secrets WHERE name IN ('payment_inbox_url', 'payment_inbox_apikey', 'payment_inbox_token');

  st.request_id := net.http_post(
    url := v_url || '/rest/v1/rpc/crm_service_upi_card_feed',
    body := jsonb_build_object('p_token', v_token, 'p_updated_since', st.cursor_at),
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_key),
    timeout_milliseconds := 15000);

  UPDATE public.payment_inbox_sync_state SET
    cursor_at = st.cursor_at, request_id = st.request_id, requested_at = now(),
    last_ok_at = st.last_ok_at, last_error = st.last_error, last_error_at = st.last_error_at
  WHERE id = 1;

  PERFORM public._payment_inbox_warm();
END;
$function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
