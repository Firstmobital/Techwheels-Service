-- Rollback of DBL-0265. Matches to desk entries are closed first: the old "Remove match" would reverse those receipts.
BEGIN;
UPDATE public.payment_inbox_payment_links SET undone_at = now(), undone_by = 'rollback DBL-0265' WHERE NOT posted_line AND undone_at IS NULL;
DROP FUNCTION IF EXISTS public.payment_inbox_list_entries(text, text, text, integer, integer);
DROP FUNCTION IF EXISTS public.payment_inbox_entry_candidates(text, bigint, text);
DROP FUNCTION IF EXISTS public.payment_inbox_payment_entries(uuid, text);
DROP FUNCTION IF EXISTS public.payment_inbox_verify_entry(uuid, text, bigint, text);
DROP FUNCTION IF EXISTS public._payment_inbox_desk_entries();
DROP FUNCTION IF EXISTS public._payment_inbox_entry_json(text, bigint);
DROP FUNCTION IF EXISTS public._payment_inbox_payment_json(uuid);
DROP FUNCTION IF EXISTS public._payment_inbox_payment_rows();

CREATE OR REPLACE FUNCTION public._payment_inbox_payment_rows()
RETURNS TABLE (id uuid, state text, link_id bigint, used_kind text, used_id bigint, used_by text, used_at timestamptz, conflict boolean)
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
    SELECT DISTINCT ON (k.payment_id) k.payment_id, k.id, k.target_kind, k.target_id, k.created_by, k.created_at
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
         p.inbox_status = 'LINKED' AND (k.id IS NOT NULL OR t.pid IS NOT NULL)
    FROM public.payment_inbox_payments p
    LEFT JOIN linked k ON k.payment_id = p.id
    LEFT JOIN typed t ON t.pid = p.id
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
        'suggestion', CASE WHEN t.pid IS NOT NULL THEN public._payment_inbox_target_json(t.kind, t.tid)
            || jsonb_build_object('score', t.score, 'others', t.n - 1, 'reasons', to_jsonb(array_remove(ARRAY[
                 CASE WHEN t.by_phone THEN 'Phone' END, CASE WHEN t.by_name THEN 'Name' END, CASE WHEN t.by_amount THEN 'Amount' END], NULL))) END)
        ORDER BY pg.received_at DESC, pg.id), '[]'::jsonb) FROM pg LEFT JOIN top t ON t.pid = pg.id)) INTO v;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_unlink_payment(p_link_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE k public.payment_inbox_payment_links%ROWTYPE; v_actor text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  IF nullif(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Write a reason' USING ERRCODE = '23514'; END IF;
  SELECT * INTO k FROM public.payment_inbox_payment_links WHERE id = p_link_id FOR UPDATE;
  IF NOT FOUND OR k.undone_at IS NOT NULL THEN RAISE EXCEPTION 'Already undone' USING ERRCODE = '23514'; END IF;
  IF k.target_kind = 'bodyshop' THEN
    PERFORM public.reverse_bodyshop_settlement_line(k.line_id, 'Payment Inbox: ' || btrim(p_reason));
  ELSE
    PERFORM public.accounts_void_payment_line(k.line_id, 'Payment Inbox: ' || btrim(p_reason));
  END IF;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  UPDATE public.payment_inbox_payment_links SET undone_at = now(), undone_by = v_actor WHERE id = k.id;
END $$;

REVOKE ALL ON FUNCTION public._payment_inbox_payment_rows() FROM PUBLIC, anon, authenticated;
COMMIT;
