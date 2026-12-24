-- Rollback DBL-0279 (Ajmer Road desk: credit, outstanding, refunds). Refuses once any of it has been used. The desk of DBL-0278 stays.
-- Deploy the web app without the phase 2 tabs first.
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.branch_desk_credits) OR EXISTS (SELECT 1 FROM public.branch_desk_followups) OR EXISTS (SELECT 1 FROM public.branch_desk_refunds) THEN
    RAISE EXCEPTION 'credit, follow-up or refund records exist: keep them';
  END IF;
END $$;
DROP TRIGGER trg_branch_desk_receipts_credit ON public.branch_desk_receipts;
DROP FUNCTION public.trg_branch_desk_receipts_credit(), public._branch_desk_credit_close(bigint), public._branch_desk_credit_check(bigint, numeric, date), public._branch_desk_due(bigint),
  public.branch_desk_credit_check(text, bigint, numeric, date), public.branch_desk_request_credit(text, bigint, numeric, text, text, date), public.branch_desk_credit_requests(text, text, integer, integer),
  public.branch_desk_decide_credit(text, bigint, boolean, text), public.branch_desk_revoke_credit(text, bigint, text), public.branch_desk_outstanding(text, text, text, integer, integer),
  public.branch_desk_log_followup(text, bigint, text, date), public.branch_desk_refunds(text, text, text, integer, integer),
  public.branch_desk_decide_refund(text, bigint, boolean, numeric, text), public.branch_desk_reopen_refund(text, bigint, text);

-- The functions exactly as in DBL-0278.
CREATE OR REPLACE FUNCTION public._branch_desk_require(p_branch text, p_modify boolean) RETURNS public.branch_desks
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE d public.branch_desks%ROWTYPE;
BEGIN
  SELECT * INTO d FROM public.branch_desks WHERE branch = p_branch;
  IF auth.uid() IS NULL OR d.branch IS NULL
     OR NOT COALESCE(CASE WHEN p_modify THEN public.has_module_modify(d.module_name)
                          ELSE public.has_module_view(d.module_name) OR public.has_module_modify(d.module_name) END, false) THEN
    RAISE EXCEPTION 'permission denied: this needs % access to the branch Accounts desk', CASE WHEN p_modify THEN 'modify' ELSE 'view' END
      USING ERRCODE = '42501';
  END IF;
  RETURN d;
END $$;

CREATE OR REPLACE FUNCTION public._branch_desk_sync(p_branch text, p_force boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE d public.branch_desks%ROWTYPE; r record; v_bill bigint; v_n integer;
BEGIN
  SELECT * INTO d FROM public.branch_desks WHERE branch = p_branch;
  IF NOT p_force AND d.last_synced_at > now() - interval '45 seconds' THEN RETURN; END IF;
  -- Someone is capturing or syncing: the list shows what is there and refreshes next time.
  IF NOT pg_try_advisory_xact_lock(88342378, hashtext(p_branch)) THEN RETURN; END IF;

  WITH latest AS MATERIALIZED (
    SELECT DISTINCT ON (upper(btrim(x.invoice_number))) x.*,
           public.dms_sa_code_key(COALESCE(NULLIF(btrim(x.employee_code), ''), x.sr_assigned_to)) AS sa_key
      FROM public.psf_revenue_dms x
     WHERE NULLIF(btrim(x.invoice_number), '') IS NOT NULL AND x.invoice_date >= d.start_date
     ORDER BY upper(btrim(x.invoice_number)), x.updated_at DESC, x.id DESC
  ), dms AS MATERIALIZED (
  SELECT upper(btrim(l.invoice_number)) AS invoice_key, btrim(l.invoice_number) AS invoice_number, l.invoice_date, NULLIF(upper(btrim(l.job_card_number)), '') AS job_card_number,
         public.cash_book_normalize_reg(l.vehicle_registration_number) AS reg_number,
         COALESCE(NULLIF(btrim(concat_ws(' ', NULLIF(btrim(l.first_name), ''), NULLIF(btrim(l.last_name), ''))), ''), NULLIF(btrim(l.account), '')) AS customer_name,
         COALESCE(public.cash_book_normalize_mobile(l.contact_cell_phone), public.cash_book_normalize_mobile(l.account_phone_number)) AS customer_mobile,
         NULLIF(btrim(l.sr_type), '') AS sr_type, l.portal, round(COALESCE(l.total_invoice_amount, 0), 2) AS amount,
         COALESCE(l.invoice_status, '') = 'Cancelled' AS is_cancelled
    FROM latest l LEFT JOIN public.dms_sa_code_branches m ON m.sa_code = l.sa_key
   WHERE public.normalize_employee_location_key(COALESCE(m.branch, NULLIF(btrim(l.location), ''), l.branch)) = d.branch_key
  ), up AS (
  INSERT INTO public.branch_desk_bills AS b (branch, invoice_key, invoice_number, invoice_date, job_card_number, reg_number, customer_name,
                                             customer_mobile, sr_type, portal, amount, is_cancelled)
  SELECT d.branch, invoice_key, invoice_number, invoice_date, job_card_number, reg_number, customer_name, customer_mobile, sr_type, portal, amount, is_cancelled
    FROM dms ORDER BY invoice_date, invoice_key
  ON CONFLICT (invoice_key) DO UPDATE SET
    invoice_number = excluded.invoice_number, invoice_date = excluded.invoice_date, job_card_number = excluded.job_card_number,
    reg_number = excluded.reg_number, customer_name = excluded.customer_name, customer_mobile = excluded.customer_mobile,
    sr_type = excluded.sr_type, portal = excluded.portal, amount = excluded.amount, is_cancelled = excluded.is_cancelled, in_dms = true, updated_at = now()
  WHERE b.branch = excluded.branch
    AND (b.invoice_date, b.job_card_number, b.reg_number, b.customer_name, b.customer_mobile, b.sr_type, b.portal, b.amount, b.is_cancelled, b.in_dms)
        IS DISTINCT FROM (excluded.invoice_date, excluded.job_card_number, excluded.reg_number, excluded.customer_name, excluded.customer_mobile,
                          excluded.sr_type, excluded.portal, excluded.amount, excluded.is_cancelled, true)
  )
  UPDATE public.branch_desk_bills b SET in_dms = false, updated_at = now()
   WHERE b.branch = d.branch AND b.in_dms AND b.invoice_date >= d.start_date
     AND NOT EXISTS (SELECT 1 FROM dms x WHERE x.invoice_key = b.invoice_key);

  -- Money taken before the bill arrived joins its bill when exactly one bill fits.
  FOR r IN SELECT * FROM public.branch_desk_receipts x WHERE x.branch = d.branch AND x.bill_id IS NULL AND x.voided_at IS NULL ORDER BY x.id LOOP
    SELECT min(q.id), count(*) INTO v_bill, v_n FROM (
      SELECT b.id FROM public.branch_desk_bills b
       WHERE b.branch = d.branch AND b.in_dms AND NOT b.is_cancelled AND b.amount > 0
         AND CASE WHEN r.job_card_number IS NOT NULL THEN b.job_card_number = r.job_card_number
                  ELSE b.reg_number = r.reg_number AND b.invoice_date BETWEEN r.received_date - 1 AND r.received_date + 10 END
         AND b.amount - COALESCE((SELECT sum(z.amount) FROM public.branch_desk_receipts z WHERE z.bill_id = b.id AND z.voided_at IS NULL), 0) >= r.amount - 0.99) q;
    IF v_n = 1 THEN
      UPDATE public.branch_desk_receipts SET bill_id = v_bill, bill_amount_seen = (SELECT amount FROM public.branch_desk_bills WHERE id = v_bill) WHERE id = r.id;
      PERFORM public._branch_desk_audit(r.id, 'auto_attached', NULL, jsonb_build_object('bill_id', v_bill));
    END IF;
  END LOOP;

  -- Payments that reached the inbox after the receipt was typed.
  FOR r IN SELECT x.id FROM public.branch_desk_receipts x
            WHERE x.branch = d.branch AND x.voided_at IS NULL AND x.payment_id IS NULL AND x.payment_mode IN ('upi', 'card')
              AND public._branch_desk_find_payment(x.payment_mode, x.reference, x.received_date, x.amount) IS NOT NULL ORDER BY x.id LOOP
    PERFORM public._branch_desk_try_match(r.id);
  END LOOP;

  -- Cash taken before the branch's cash book was opened.
  PERFORM public.cash_book_sync_branch_desk(x.id) FROM public.branch_desk_receipts x
   WHERE x.branch = d.branch AND x.payment_mode = 'cash' AND x.voided_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.cash_book_entries e WHERE e.source_table = 'branch_desk_receipts' AND e.source_id = x.id
                        AND e.status = 'posted' AND e.reverses_entry_id IS NULL);

  UPDATE public.branch_desks SET last_synced_at = now() WHERE branch = d.branch;
END $$;

CREATE OR REPLACE FUNCTION public._branch_desk_bill_rows(p_branch text) RETURNS TABLE (id bigint, invoice_date date, amount numeric, received numeric, due numeric, status text, flag text, verify text, j jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
  WITH r AS MATERIALIZED (
    SELECT x.bill_id, sum(x.amount) AS received, bool_or(x.verify IN ('mismatch', 'used_elsewhere')) AS bad, bool_or(x.verify IN ('pending', 'bank_pending')) AS pend,
           bool_or(x.verify = 'verified') AS ok,
           sum(x.amount) FILTER (WHERE x.verify = 'verified') AS verified_amount, string_agg(DISTINCT x.j ->> 'payment_mode', ',') AS modes, max(x.id) AS last_id
      FROM public._branch_desk_receipt_rows(p_branch) x WHERE x.verify <> 'voided' AND x.bill_id IS NOT NULL GROUP BY x.bill_id
  ), s AS (
    SELECT b.*, COALESCE(r.received, 0) AS received, r.bad, r.pend, r.ok, r.verified_amount, r.modes,
           (SELECT z.bill_amount_seen FROM public.branch_desk_receipts z WHERE z.id = r.last_id) AS seen, public._branch_desk_round_limit(b.amount) AS lim
      FROM public.branch_desk_bills b JOIN public.branch_desks d ON d.branch = b.branch LEFT JOIN r ON r.bill_id = b.id
     WHERE b.branch = p_branch AND b.invoice_date >= d.start_date AND (b.in_dms OR r.bill_id IS NOT NULL)
  ), t AS (
    SELECT s.*, CASE WHEN s.is_cancelled OR NOT s.in_dms THEN 'cancelled' WHEN s.amount <= 0 AND s.received = 0 THEN 'no_charge' WHEN s.received = 0 THEN 'awaiting'
                     WHEN s.received - s.amount >= 1 THEN 'excess' WHEN s.received >= s.amount THEN 'settled' WHEN s.amount - s.received <= s.lim THEN 'round_off' ELSE 'part_paid' END AS status,
           CASE WHEN s.received > 0 AND NOT s.in_dms THEN 'missing_paid' WHEN s.received > 0 AND s.is_cancelled THEN 'cancelled_paid'
                WHEN s.received > 0 AND s.seen IS DISTINCT FROM s.amount THEN 'amount_changed' END AS flag,
           CASE WHEN s.received = 0 THEN NULL WHEN s.bad THEN 'mismatch' WHEN s.pend THEN 'pending' WHEN s.ok THEN 'verified' ELSE 'cash' END AS verify
      FROM s
  ), u AS (SELECT t.*, CASE WHEN t.status IN ('awaiting', 'part_paid') THEN t.amount - t.received ELSE 0 END AS due FROM t)
  SELECT u.id, u.invoice_date, u.amount, u.received, u.due, u.status, u.flag, u.verify,
         jsonb_build_object('id', u.id, 'invoice_number', u.invoice_number, 'invoice_date', u.invoice_date, 'job_card_number', u.job_card_number, 'reg_number', u.reg_number,
           'customer_name', u.customer_name, 'customer_mobile', u.customer_mobile, 'sr_type', u.sr_type, 'portal', u.portal, 'amount', u.amount, 'received', u.received,
           'due', u.due, 'status', u.status, 'flag', u.flag, 'amount_seen', u.seen, 'verify', u.verify, 'verified_amount', COALESCE(u.verified_amount, 0), 'modes', u.modes)
    FROM u
$$;

CREATE OR REPLACE FUNCTION public.branch_desk_bills(p_branch text, p_status text DEFAULT NULL, p_from date DEFAULT NULL, p_to date DEFAULT NULL,
  p_search text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE d public.branch_desks%ROWTYPE; v_q text := lower(NULLIF(btrim(p_search), '')); v jsonb;
BEGIN
  d := public._branch_desk_require(p_branch, false);
  PERFORM public._branch_desk_sync(p_branch, COALESCE(p_force, false));
  WITH a AS MATERIALIZED (SELECT * FROM public._branch_desk_bill_rows(p_branch)),
  p AS MATERIALIZED (SELECT * FROM a WHERE (p_from IS NULL OR a.invoice_date >= p_from) AND (p_to IS NULL OR a.invoice_date <= p_to)),
  f AS MATERIALIZED (SELECT * FROM p WHERE CASE COALESCE(p_status, 'all') WHEN 'all' THEN true WHEN 'due' THEN p.status IN ('awaiting', 'part_paid')
           WHEN 'settled' THEN p.status IN ('settled', 'round_off', 'excess') WHEN 'attention' THEN p.flag IS NOT NULL OR p.verify = 'mismatch' OR p.status = 'excess' ELSE p.status = p_status END
        AND (v_q IS NULL OR position(v_q in lower(concat_ws(' ', p.j ->> 'invoice_number', p.j ->> 'job_card_number', p.j ->> 'reg_number', p.j ->> 'customer_name', p.j ->> 'customer_mobile', p.amount))) > 0)),
  rc AS MATERIALIZED (SELECT x.*, x.j ->> 'payment_mode' AS mode FROM public._branch_desk_receipt_rows(p_branch) x WHERE x.verify <> 'voided')
  SELECT jsonb_build_object(
    'can_modify', public.has_module_modify(d.module_name), 'is_admin', public.is_admin(),
    'branch', p_branch, 'start_date', d.start_date, 'terminals', to_jsonb(d.terminals), 'today', public.accounts_today(),
    'cash_book_open', EXISTS (SELECT 1 FROM public.cash_book_branches c WHERE c.branch = public.cash_book_branch_for(p_branch)),
    'last_bill_date', (SELECT max(invoice_date) FROM a),
    'summary', (SELECT jsonb_build_object(
        'bills', count(*) FILTER (WHERE status NOT IN ('cancelled', 'no_charge')), 'billed', COALESCE(sum(amount) FILTER (WHERE status NOT IN ('cancelled', 'no_charge')), 0),
        'received', COALESCE(sum(received) FILTER (WHERE status <> 'cancelled'), 0), 'due', COALESCE(sum(due), 0), 'due_count', count(*) FILTER (WHERE due > 0),
        'attention', count(*) FILTER (WHERE flag IS NOT NULL OR verify = 'mismatch' OR status = 'excess')) FROM p),
    'collected', (SELECT COALESCE(jsonb_object_agg(mode, amt), '{}'::jsonb) FROM (SELECT mode, sum(amount) amt FROM rc
        WHERE (p_from IS NULL OR received_date >= p_from) AND (p_to IS NULL OR received_date <= p_to) GROUP BY mode) z),
    'verify_counts', (SELECT COALESCE(jsonb_object_agg(verify, n), '{}'::jsonb) FROM (SELECT verify, count(*) n FROM rc GROUP BY verify) z),
    'verify_amounts', (SELECT COALESCE(jsonb_object_agg(verify, n), '{}'::jsonb) FROM (SELECT verify, sum(amount) n FROM rc GROUP BY verify) z),
    'awaiting_bill', (SELECT count(*) FROM rc WHERE bill_id IS NULL),
    'total', (SELECT count(*) FROM f),
    'rows', (SELECT COALESCE(jsonb_agg(q.j ORDER BY q.invoice_date DESC, q.id DESC), '[]'::jsonb)
               FROM (SELECT * FROM f ORDER BY invoice_date DESC, id DESC LIMIT LEAST(GREATEST(p_limit, 1), 2000) OFFSET GREATEST(p_offset, 0)) q)) INTO v;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.branch_desk_bill_detail(p_branch text, p_bill_id bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
BEGIN
  PERFORM public._branch_desk_require(p_branch, false);
  RETURN jsonb_build_object('bill', (SELECT b.j FROM public._branch_desk_bill_rows(p_branch) b WHERE b.id = p_bill_id),
    'receipts', (SELECT COALESCE(jsonb_agg(r.j ORDER BY r.id), '[]'::jsonb) FROM public._branch_desk_receipt_rows(p_branch) r WHERE r.bill_id = p_bill_id),
    'round_off_limit', (SELECT public._branch_desk_round_limit(amount) FROM public.branch_desk_bills WHERE id = p_bill_id));
END $$;

DROP TABLE public.branch_desk_credits, public.branch_desk_followups, public.branch_desk_refunds;
ALTER TABLE public.branch_desks DROP COLUMN credit_module;
DELETE FROM public.modules WHERE name = 'accounts_ajmer_road_credit';
COMMIT;
