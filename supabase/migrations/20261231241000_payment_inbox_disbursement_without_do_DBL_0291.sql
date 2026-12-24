-- DBL-0291 — Payment Inbox, Disbursements: a payment can be posted on a file for which no DO came.
-- The person confirms the total the insurer pays for the car (filled in from the payment); it is stored as the DO amount, so the
-- customer share and the dues are worked out as on every other file. Undo removes it again. A real DO can still replace it in the DO tab.
-- Rollback: supabase/sql_checks/rollback/20261231241000_payment_inbox_disbursement_without_do_rollback_DBL_0291.sql
BEGIN;

ALTER TABLE public.payment_inbox_disbursement_actions
  ADD COLUMN IF NOT EXISTS do_set numeric(14,2),   -- the DO amount this posting put on a file that had none
  ADD COLUMN IF NOT EXISTS do_before jsonb;

CREATE OR REPLACE FUNCTION public._payment_inbox_do_from_payment(p_repair_card_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions a JOIN public.bodyshop_settlements s ON s.repair_card_id = a.repair_card_id
                  WHERE a.repair_card_id = p_repair_card_id AND a.do_set = s.do_amount)
     -- confirmed in the DO tab since then: a real DO
     AND NOT EXISTS (SELECT 1 FROM public.payment_inbox_do_actions x JOIN public.bodyshop_settlements s ON s.repair_card_id = x.repair_card_id
                      WHERE x.repair_card_id = p_repair_card_id AND x.action = 'applied' AND x.undone_at IS NULL AND x.amount = s.do_amount)
$$;
REVOKE ALL ON FUNCTION public._payment_inbox_do_from_payment(integer) FROM PUBLIC, anon, authenticated;

DO $mig$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public._payment_inbox_disbursement_rows()'::regprocedure); o := d;
  d := replace(d, $a$WHEN s.do_payment_status = 'received'
$a$, $b$-- DBL-0291: a DO taken from a payment is always fully paid, so it says nothing about the next payment
              WHEN s.do_payment_status = 'received' AND NOT public._payment_inbox_do_from_payment(j.file_id)
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: _payment_inbox_disbursement_rows'; END IF;
  EXECUTE d;
  d := pg_get_functiondef('public.payment_inbox_file_detail(integer)'::regprocedure); o := d;
  d := replace(d, $a$'insurance_due', s.insurance_due_amount,$a$, $b$'insurance_due', s.insurance_due_amount, 'do_from_payment', public._payment_inbox_do_from_payment(p_repair_card_id),$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: payment_inbox_file_detail'; END IF;
  EXECUTE d;
  d := pg_get_functiondef('public._bodyshop_insurance_recon_capture_do(integer,numeric)'::regprocedure); o := d;
  d := replace(d, $a$AND s.do_amount = a.amount) THEN$a$, $b$AND s.do_amount = a.amount)
     OR public._payment_inbox_do_from_payment(p_repair_card_id) THEN$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: _bodyshop_insurance_recon_capture_do'; END IF;
  EXECUTE d;
END $mig$;

DROP FUNCTION IF EXISTS public.payment_inbox_post_disbursement(bigint, integer, numeric, numeric, numeric, date, text, text);
CREATE OR REPLACE FUNCTION public.payment_inbox_post_disbursement(
  p_event_id bigint, p_repair_card_id integer, p_main numeric, p_gst numeric, p_tds numeric, p_date date, p_reference text, p_reason text DEFAULT NULL, p_do_amount numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE
  d record; s public.bodyshop_settlements%ROWTYPE; v_actor text; v_max bigint; v_ids bigint[]; v_id bigint; v_warn text;
  v_main numeric := round(greatest(coalesce(p_main, 0), 0), 2); v_gst numeric := round(greatest(coalesce(p_gst, 0), 0), 2);
  v_tds numeric := round(greatest(coalesce(p_tds, 0), 0), 2);
  v_ref text := nullif(btrim(p_reference), ''); v_reason text := nullif(btrim(p_reason), ''); v_utr text;
  v_do numeric := round(p_do_amount, 2); v_do_set numeric; v_before jsonb; v_due numeric; v_paid numeric; v_invoice numeric;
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
  v_due := coalesce(s.insurance_due_amount, 0);
  v_invoice := coalesce(s.invoice_amount, (SELECT c.billed_amount FROM public.bodyshop_repair_cards c WHERE c.id = p_repair_card_id));
  IF s.do_amount IS NULL OR public._payment_inbox_do_from_payment(p_repair_card_id) THEN
    -- No DO came for this car: what the insurer pays is taken as the DO amount.
    SELECT coalesce(sum(l.amount), 0) INTO v_paid FROM public.bodyshop_settlement_lines l
     WHERE l.repair_card_id = p_repair_card_id AND l.party = 'insurance' AND l.line_type IN ('do_component', 'waiver') AND NOT l.is_reversed;
    IF v_do IS NULL THEN
      IF s.do_amount IS NULL THEN RAISE EXCEPTION 'This file has no DO amount. Refresh the page and enter the total the insurer pays.' USING ERRCODE = '23514'; END IF;
    ELSIF v_do < v_paid + v_main + v_gst + v_tds - 1 THEN
      RAISE EXCEPTION 'The insurer total cannot be less than what is posted (₹%)', v_paid + v_main + v_gst + v_tds USING ERRCODE = '23514';
    ELSIF v_do IS DISTINCT FROM s.do_amount THEN
      v_do_set := v_do;
      v_due := v_do - v_paid;
    END IF;
  ELSIF v_do IS NOT NULL AND abs(v_do - s.do_amount) > 0.5 THEN
    RAISE EXCEPTION 'This file has a DO of ₹%. Refresh the list.', s.do_amount USING ERRCODE = '23514';
  END IF;

  IF v_reason IS NULL THEN
    v_utr := upper(regexp_replace(coalesce(v_ref, ''), '[^0-9A-Za-z]', '', 'g'));
    SELECT CASE WHEN length(v_utr) >= 6 AND position(v_utr in upper(regexp_replace(coalesce(l.reference, ''), '[^0-9A-Za-z]', '', 'g'))) > 0
                THEN 'This UTR is already on the file' ELSE format('₹%s is already on the file', l.amount) END
      INTO v_warn FROM public.bodyshop_settlement_lines l
     WHERE l.repair_card_id = p_repair_card_id AND l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
       AND (length(v_utr) >= 6 AND position(v_utr in upper(regexp_replace(coalesce(l.reference, ''), '[^0-9A-Za-z]', '', 'g'))) > 0
            OR l.component = 'MAIN' AND v_main > 0 AND abs(l.amount - v_main) <= 1 OR l.component = 'GST' AND v_gst > 0 AND abs(l.amount - v_gst) <= 1)
     LIMIT 1;
    IF v_warn IS NULL AND v_main + v_gst + v_tds > v_due + 1 THEN
      v_warn := format('The insurer owes only ₹%s on this file', v_due);
    END IF;
    IF v_warn IS NULL AND v_do_set > v_invoice + 1 THEN v_warn := format('The insurer total is more than the invoice of ₹%s', v_invoice); END IF;
    IF v_warn IS NOT NULL THEN RAISE EXCEPTION '%. Write a reason to post it anyway.', v_warn USING ERRCODE = '23514'; END IF;
  END IF;

  IF v_do_set IS NOT NULL THEN
    PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
    SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
    v_id := public._bodyshop_ensure_settlement(p_repair_card_id);  -- on its own: inside the query it would run once per row
    SELECT * INTO s FROM public.bodyshop_settlements x WHERE x.id = v_id FOR UPDATE;
    v_before := jsonb_build_object('do_amount', s.do_amount, 'do_status', coalesce(s.do_status, 'pending'), 'do_reference', s.do_reference,
                                   'do_not_received', s.do_not_received, 'customer_diff_amount', s.customer_diff_amount);
    UPDATE public.bodyshop_settlements
       SET do_amount = v_do_set, do_status = 'received', do_not_received = false, do_reference = coalesce(nullif(btrim(do_reference), ''), 'No DO, from insurer payment'),
           invoice_amount = coalesce(invoice_amount, v_invoice), updated_by = v_actor, updated_at = now()
     WHERE id = s.id;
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
  INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, line_ids, main_amount, gst_amount, tds_amount, note, created_by, do_set, do_before)
  VALUES (d.pay_key, d.event_id, 'posted', p_repair_card_id, v_ids, v_main, v_gst, v_tds, v_reason, v_actor, v_do_set, v_before) RETURNING id INTO v_id;
  RETURN jsonb_build_object('action_id', v_id, 'card', public._payment_inbox_card_json(p_repair_card_id));
END $$;
REVOKE ALL ON FUNCTION public.payment_inbox_post_disbursement(bigint, integer, numeric, numeric, numeric, date, text, text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_inbox_post_disbursement(bigint, integer, numeric, numeric, numeric, date, text, text, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.payment_inbox_undo_disbursement(p_action_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE a public.payment_inbox_disbursement_actions%ROWTYPE; s public.bodyshop_settlements%ROWTYPE; v_before jsonb; v_actor text; v_line bigint;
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
  -- A DO amount taken from payments goes back too, but not while other money stands on it.
  IF public._payment_inbox_do_from_payment(a.repair_card_id) THEN
    SELECT * INTO s FROM public.bodyshop_settlements x WHERE x.repair_card_id = a.repair_card_id FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.settlement_id = s.id AND NOT l.is_reversed AND l.line_type <> 'reversal') THEN
      SELECT x.do_before INTO v_before FROM public.payment_inbox_disbursement_actions x
       WHERE x.repair_card_id = a.repair_card_id AND x.do_set IS NOT NULL AND x.do_before->>'do_amount' IS NULL ORDER BY x.id DESC LIMIT 1;
    ELSIF a.do_set = s.do_amount AND (a.do_before->>'do_amount')::numeric >= s.do_amount - coalesce(s.insurance_due_amount, 0) - 1 THEN
      v_before := a.do_before;
    END IF;
    IF v_before IS NOT NULL THEN
      PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
      UPDATE public.bodyshop_settlements
         SET do_amount = (v_before->>'do_amount')::numeric, do_status = coalesce(v_before->>'do_status', 'pending'), do_reference = v_before->>'do_reference',
             do_not_received = coalesce((v_before->>'do_not_received')::boolean, false),
             customer_diff_amount = (v_before->>'customer_diff_amount')::numeric, updated_by = v_actor, updated_at = now()
       WHERE id = s.id;
      PERFORM public.recalc_bodyshop_settlement(s.id);
    END IF;
  END IF;
  UPDATE public.payment_inbox_disbursement_actions SET undone_at = now(), undone_by = v_actor, undo_reason = btrim(p_reason) WHERE id = a.id;
END $$;

COMMIT;
