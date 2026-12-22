-- DBL-0265 — Payment Inbox, UPI + Credit card: every UPI / card receipt typed on the desk (Bodyshop and Mechanical) is listed,
-- and is verified by matching it to a payment received in Sales. A match to a typed receipt posts nothing new.
-- Rollback: supabase/sql_checks/rollback/20261222235500_payment_inbox_verify_entries_rollback_DBL_0265.sql
BEGIN;

ALTER TABLE public.payment_inbox_payment_links ADD COLUMN IF NOT EXISTS posted_line boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.payment_inbox_payment_links.posted_line IS 'false: the receipt was typed on the desk and only verified here, so removing the match leaves it';

DROP FUNCTION IF EXISTS public._payment_inbox_payment_rows();
CREATE OR REPLACE FUNCTION public._payment_inbox_payment_rows()
RETURNS TABLE (id uuid, state text, link_id bigint, used_kind text, used_id bigint, used_by text, used_at timestamptz, conflict boolean, line_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH lines AS MATERIALIZED (
    SELECT 'bodyshop'::text AS kind, l.repair_card_id::bigint AS target, l.id AS line_id, upper(btrim(l.reference)) AS ref, l.amount, l.payment_mode AS mode,
           l.txn_date AS d, l.actor_email AS by, l.created_at AS at
      FROM public.bodyshop_settlement_lines l
     WHERE l.party = 'customer' AND l.line_type = 'receipt' AND NOT l.is_reversed
    UNION ALL
    SELECT 'mechanical', m.reception_entry_id, m.id, upper(btrim(m.reference)), m.amount, m.payment_mode, m.payment_received_date, m.posted_by, m.posted_at
      FROM public.accounts_mechanical_payment_lines m
     WHERE m.voided_at IS NULL AND m.payment_mode <> 'round_off'
  ), linked AS (
    SELECT DISTINCT ON (k.payment_id) k.payment_id, k.id, k.line_id, k.target_kind, k.target_id, k.created_by, k.created_at
      FROM public.payment_inbox_payment_links k
      JOIN lines l ON l.kind = k.target_kind AND l.line_id = k.line_id
     WHERE k.undone_at IS NULL ORDER BY k.payment_id, k.id DESC
  ), typed_hits AS (
    SELECT p.id AS pid, l.* FROM public.payment_inbox_payments p JOIN lines l ON l.ref = upper(p.source_ref) WHERE length(p.source_ref) >= 8
    UNION ALL
    SELECT p.id, l.* FROM public.payment_inbox_payments p JOIN lines l ON l.ref = upper(p.reference_no) WHERE length(p.reference_no) >= 8
    UNION ALL  -- cards: the desk writes the 6-character approval code (or the end of the RRN), so amount and day must agree too
    SELECT p.id, l.* FROM public.payment_inbox_payments p
      JOIN lines l ON l.mode = 'card' AND l.amount = p.amount AND l.ref IN (upper(p.auth_code), right(p.reference_no, 6))
                  AND abs(l.d - (p.received_at AT TIME ZONE 'Asia/Kolkata')::date) <= 3
     WHERE p.method = 'CARD'
  ), typed AS (
    SELECT DISTINCT ON (pid) * FROM typed_hits ORDER BY pid, at DESC
  )
  SELECT p.id,
         CASE WHEN k.id IS NOT NULL OR t.pid IS NOT NULL THEN 'matched'
              WHEN p.inbox_status <> 'UNLINKED' THEN 'sales'
              WHEN p.ignored_at IS NOT NULL THEN 'ignored'
              ELSE 'open' END,
         k.id, coalesce(k.target_kind, t.kind), coalesce(k.target_id, t.target), coalesce(k.created_by, t.by), coalesce(k.created_at, t.at),
         p.inbox_status = 'LINKED' AND (k.id IS NOT NULL OR t.pid IS NOT NULL), coalesce(k.line_id, t.line_id)
    FROM public.payment_inbox_payments p
    LEFT JOIN linked k ON k.payment_id = p.id
    LEFT JOIN typed t ON t.pid = p.id
$$;

-- state: verified, open, or before (older than the first payment the Sales feed holds, so there is nothing to check it against).
CREATE OR REPLACE FUNCTION public._payment_inbox_desk_entries()
RETURNS TABLE (kind text, line_id bigint, target_id bigint, mode text, amount numeric, paid_on date, reference text, entered_by text, entered_at timestamptz,
               job_card_no text, reg_number text, customer_name text, phone text, invoice_number text, state text, payment_id uuid, link_id bigint, posted_here boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH l AS (
    SELECT 'bodyshop'::text AS kind, x.id AS line_id, x.repair_card_id::bigint AS target_id, x.payment_mode AS mode, x.amount, x.txn_date AS paid_on,
           nullif(btrim(x.reference), '') AS reference, x.actor_email AS entered_by, x.created_at AS entered_at,
           c.job_card_no, c.reg_number, c.customer_name, c.customer_phone AS ph, s.invoice_number
      FROM public.bodyshop_settlement_lines x JOIN public.bodyshop_repair_cards c ON c.id = x.repair_card_id
      LEFT JOIN public.bodyshop_settlements s ON s.id = x.settlement_id
     WHERE x.party = 'customer' AND x.line_type = 'receipt' AND NOT x.is_reversed AND x.payment_mode IN ('upi', 'card')
    UNION ALL
    SELECT 'mechanical', m.id, m.reception_entry_id, m.payment_mode, m.amount, m.payment_received_date, nullif(btrim(m.reference), ''), m.posted_by, m.posted_at,
           coalesce(i.jc_number, e.jc_number), e.reg_number, e.owner_name, e.owner_phone, i.invoice_number
      FROM public.accounts_mechanical_payment_lines m JOIN public.service_reception_entries e ON e.id = m.reception_entry_id
      LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = m.reception_entry_id
     WHERE m.voided_at IS NULL AND m.payment_mode IN ('upi', 'card')
  ), used AS MATERIALIZED (
    SELECT DISTINCT ON (r.used_kind, r.line_id) r.used_kind, r.line_id, r.id, r.link_id
      FROM public._payment_inbox_payment_rows() r WHERE r.line_id IS NOT NULL ORDER BY r.used_kind, r.line_id, r.link_id DESC NULLS LAST
  ), refs AS MATERIALIZED (  -- one payment typed on two files: both carry its reference
    SELECT DISTINCT ON (z.ref) z.ref, z.id FROM (
      SELECT upper(btrim(p.source_ref)) AS ref, p.id FROM public.payment_inbox_payments p WHERE length(p.source_ref) >= 8
      UNION ALL SELECT upper(btrim(p.reference_no)), p.id FROM public.payment_inbox_payments p WHERE length(p.reference_no) >= 8) z ORDER BY z.ref, z.id
  ), feed AS (
    SELECT min(p.received_at) FILTER (WHERE p.method = 'CARD') AS card, min(p.received_at) FILTER (WHERE p.method IS DISTINCT FROM 'CARD') AS upi
      FROM public.payment_inbox_payments p WHERE p.inbox_status = 'UNLINKED'
  )
  SELECT l.kind, l.line_id, l.target_id, l.mode, l.amount, l.paid_on, l.reference, l.entered_by, l.entered_at, l.job_card_no, l.reg_number, l.customer_name,
         nullif(right(regexp_replace(coalesce(l.ph, ''), '\D', '', 'g'), 10), ''), l.invoice_number,
         CASE WHEN coalesce(u.id, f.id) IS NOT NULL THEN 'verified'
              WHEN l.paid_on < (CASE WHEN l.mode = 'card' THEN feed.card ELSE feed.upi END AT TIME ZONE 'Asia/Kolkata')::date THEN 'before' ELSE 'open' END,
         coalesce(u.id, f.id), u.link_id, coalesce(k.posted_line, false)
    FROM l CROSS JOIN feed
    LEFT JOIN used u ON u.used_kind = l.kind AND u.line_id = l.line_id
    LEFT JOIN refs f ON f.ref = upper(l.reference)
    LEFT JOIN public.payment_inbox_payment_links k ON k.id = u.link_id
$$;

CREATE OR REPLACE FUNCTION public._payment_inbox_entry_json(p_kind text, p_line_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public._payment_inbox_target_json(p_kind, q.target) || jsonb_build_object('line_id', p_line_id, 'mode', q.mode, 'amount', q.amount, 'paid_on', q.d,
           'reference', q.ref, 'entered_by', q.by, 'entered_at', q.at)
    FROM (SELECT x.repair_card_id::bigint AS target, x.payment_mode AS mode, x.amount, x.txn_date AS d, x.reference AS ref, x.actor_email AS by, x.created_at AS at
            FROM public.bodyshop_settlement_lines x WHERE p_kind = 'bodyshop' AND x.id = p_line_id
          UNION ALL
          SELECT m.reception_entry_id, m.payment_mode, m.amount, m.payment_received_date, m.reference, m.posted_by, m.posted_at
            FROM public.accounts_mechanical_payment_lines m WHERE p_kind = 'mechanical' AND m.id = p_line_id) q
$$;

CREATE OR REPLACE FUNCTION public._payment_inbox_payment_json(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', p.id, 'method', p.method, 'amount', p.amount, 'received_at', p.received_at, 'payer_name', p.payer_name, 'payer_vpa', p.payer_vpa,
           'payer_phone', public._payment_inbox_payment_phone(p), 'masked_card', p.masked_card, 'reference', coalesce(p.source_ref, p.reference_no), 'auth_code', p.auth_code)
    FROM public.payment_inbox_payments p WHERE p.id = p_id
$$;

CREATE OR REPLACE FUNCTION public.payment_inbox_list_payments(
  p_state text DEFAULT 'open', p_method text DEFAULT NULL, p_search text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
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
    'can_modify', public.accounts_can_modify(),
    'total', (SELECT count(*) FROM s WHERE p_state = 'all' OR state = p_state),
    'counts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, count(*) n FROM s GROUP BY state) z),
    'amounts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, sum(amount) n FROM s GROUP BY state) z),
    'sync', (SELECT jsonb_build_object('last_ok_at', last_ok_at, 'last_error', last_error) FROM public.payment_inbox_sync_state),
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
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_list_entries(
  p_state text DEFAULT 'open', p_method text DEFAULT NULL, p_search text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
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
    'can_modify', public.accounts_can_modify(),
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
END $$;

-- Payments received that could be this desk entry.
CREATE OR REPLACE FUNCTION public.payment_inbox_entry_candidates(p_kind text, p_line_id bigint, p_search text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record; v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT * INTO e FROM public._payment_inbox_desk_entries() x WHERE x.kind = p_kind AND x.line_id = p_line_id;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  SELECT coalesce(jsonb_agg(public._payment_inbox_payment_json(q.id) || jsonb_build_object('reasons', to_jsonb(array_remove(ARRAY[
           CASE WHEN q.am THEN 'Amount' END, CASE WHEN q.ph THEN 'Phone' END, CASE WHEN q.dd = 0 THEN 'Date' END], NULL))) ORDER BY q.am DESC, q.ph DESC, q.dd), '[]'::jsonb) INTO v
    FROM (SELECT p.id, abs(p.amount - e.amount) <= 1 AS am, coalesce(public._payment_inbox_payment_phone(p) = e.phone, false) AS ph,
                 abs((p.received_at AT TIME ZONE 'Asia/Kolkata')::date - e.paid_on) AS dd
            FROM public.payment_inbox_payments p JOIN public._payment_inbox_payment_rows() r ON r.id = p.id
           WHERE r.state = 'open'
             AND CASE WHEN v_q IS NULL THEN abs(p.amount - e.amount) <= 1 OR public._payment_inbox_payment_phone(p) = e.phone
                      ELSE position(v_q in lower(concat_ws(' ', p.reference_no, p.source_ref, p.payer_name, p.payer_vpa, p.payer_phone, p.masked_card, p.auth_code, p.amount))) > 0 END
           ORDER BY 2 DESC, 3 DESC, 4 LIMIT 20) q;
  RETURN v;
END $$;

-- Desk entries that could be this payment.
CREATE OR REPLACE FUNCTION public.payment_inbox_payment_entries(p_payment_id uuid, p_search text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.payment_inbox_payments%ROWTYPE; v_q text := lower(nullif(btrim(p_search), '')); v_ph text; v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT * INTO p FROM public.payment_inbox_payments WHERE id = p_payment_id;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  v_ph := public._payment_inbox_payment_phone(p);
  SELECT coalesce(jsonb_agg(public._payment_inbox_entry_json(q.kind, q.line_id) || jsonb_build_object('reasons', to_jsonb(array_remove(ARRAY[
           CASE WHEN q.am THEN 'Amount' END, CASE WHEN q.ph THEN 'Phone' END, CASE WHEN q.dd = 0 THEN 'Date' END], NULL))) ORDER BY q.am DESC, q.ph DESC, q.dd), '[]'::jsonb) INTO v
    FROM (SELECT e.kind, e.line_id, abs(p.amount - e.amount) <= 1 AS am, coalesce(e.phone = v_ph, false) AS ph,
                 abs((p.received_at AT TIME ZONE 'Asia/Kolkata')::date - e.paid_on) AS dd
            FROM public._payment_inbox_desk_entries() e
           WHERE e.state <> 'verified'
             AND CASE WHEN v_q IS NULL THEN (abs(p.amount - e.amount) <= 1 AND abs((p.received_at AT TIME ZONE 'Asia/Kolkata')::date - e.paid_on) <= 10) OR e.phone = v_ph
                      ELSE position(v_q in lower(concat_ws(' ', e.reference, e.job_card_no, e.reg_number, e.customer_name, e.phone, e.invoice_number, e.amount))) > 0 END
           ORDER BY 3 DESC, 4 DESC, 5 LIMIT 20) q;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_verify_entry(p_payment_id uuid, p_kind text, p_line_id bigint, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.payment_inbox_payments%ROWTYPE; e record; v_state text; v_actor text; v_id bigint; v_reason text := nullif(btrim(p_reason), '');
BEGIN
  PERFORM public._payment_inbox_require(true);
  PERFORM pg_advisory_xact_lock(883423, hashtext(p_kind || p_line_id));
  SELECT * INTO p FROM public.payment_inbox_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found' USING ERRCODE = 'P0002'; END IF;
  SELECT r.state INTO v_state FROM public._payment_inbox_payment_rows() r WHERE r.id = p.id;
  IF v_state <> 'open' THEN RAISE EXCEPTION 'This payment is already used or closed. Refresh the list.' USING ERRCODE = '23514'; END IF;
  SELECT * INTO e FROM public._payment_inbox_desk_entries() x WHERE x.kind = p_kind AND x.line_id = p_line_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This entry is no longer on the desk. Refresh the list.' USING ERRCODE = 'P0002'; END IF;
  IF e.state = 'verified' THEN RAISE EXCEPTION 'This entry is already verified. Refresh the list.' USING ERRCODE = '23514'; END IF;
  IF abs(p.amount - e.amount) > 1 AND v_reason IS NULL THEN
    RAISE EXCEPTION 'The payment is ₹% and the entry is ₹%. Write a reason to match them.', p.amount, e.amount USING ERRCODE = '23514';
  END IF;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  INSERT INTO public.payment_inbox_payment_links (payment_id, target_kind, target_id, line_id, amount, note, created_by, posted_line)
  VALUES (p.id, e.kind, e.target_id, e.line_id, p.amount, v_reason, v_actor, false) RETURNING id INTO v_id;
  RETURN jsonb_build_object('link_id', v_id);
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_unlink_payment(p_link_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE k public.payment_inbox_payment_links%ROWTYPE; v_actor text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  IF nullif(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Write a reason' USING ERRCODE = '23514'; END IF;
  SELECT * INTO k FROM public.payment_inbox_payment_links WHERE id = p_link_id FOR UPDATE;
  IF NOT FOUND OR k.undone_at IS NOT NULL THEN RAISE EXCEPTION 'Already undone' USING ERRCODE = '23514'; END IF;
  IF NOT k.posted_line THEN NULL;  -- the entry was typed on the desk: only the match is removed
  ELSIF k.target_kind = 'bodyshop' THEN
    PERFORM public.reverse_bodyshop_settlement_line(k.line_id, 'Payment Inbox: ' || btrim(p_reason));
  ELSE
    PERFORM public.accounts_void_payment_line(k.line_id, 'Payment Inbox: ' || btrim(p_reason));
  END IF;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  UPDATE public.payment_inbox_payment_links SET undone_at = now(), undone_by = v_actor WHERE id = k.id;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
            AND p.proname IN ('_payment_inbox_payment_rows', '_payment_inbox_desk_entries', '_payment_inbox_entry_json', '_payment_inbox_payment_json',
                              'payment_inbox_list_entries', 'payment_inbox_entry_candidates', 'payment_inbox_payment_entries', 'payment_inbox_verify_entry') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname LIKE 'payment\_inbox\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig); END IF;
  END LOOP;
  -- Stops the whole change if the lists do not work.
  PERFORM count(*) FROM public._payment_inbox_desk_entries();
  IF (SELECT count(*) FROM public._payment_inbox_payment_rows()) <> (SELECT count(*) FROM public.payment_inbox_payments) THEN
    RAISE EXCEPTION 'payment inbox: payment rows failed the check';
  END IF;
END $$;

COMMIT;
