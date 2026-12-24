-- Rollback of DBL-0291. DO amounts taken from payments stay on their files; the two columns stay as the record of them.
BEGIN;

DO $mig$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public._payment_inbox_disbursement_rows()'::regprocedure); o := d;
  d := replace(d, $a$-- DBL-0291: a DO taken from a payment is always fully paid, so it says nothing about the next payment
              WHEN s.do_payment_status = 'received' AND NOT public._payment_inbox_do_from_payment(j.file_id)
$a$, $b$WHEN s.do_payment_status = 'received'
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: _payment_inbox_disbursement_rows'; END IF;
  EXECUTE d;
  d := pg_get_functiondef('public.payment_inbox_file_detail(integer)'::regprocedure); o := d;
  d := replace(d, $a$'insurance_due', s.insurance_due_amount, 'do_from_payment', public._payment_inbox_do_from_payment(p_repair_card_id),$a$, $b$'insurance_due', s.insurance_due_amount,$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: payment_inbox_file_detail'; END IF;
  EXECUTE d;
  d := pg_get_functiondef('public._bodyshop_insurance_recon_capture_do(integer,numeric)'::regprocedure); o := d;
  d := replace(d, $a$AND s.do_amount = a.amount)
     OR public._payment_inbox_do_from_payment(p_repair_card_id) THEN$a$, $b$AND s.do_amount = a.amount) THEN$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: _bodyshop_insurance_recon_capture_do'; END IF;
  EXECUTE d;
END $mig$;

DROP FUNCTION IF EXISTS public.payment_inbox_post_disbursement(bigint, integer, numeric, numeric, numeric, date, text, text, numeric);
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
REVOKE ALL ON FUNCTION public.payment_inbox_post_disbursement(bigint, integer, numeric, numeric, numeric, date, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_inbox_post_disbursement(bigint, integer, numeric, numeric, numeric, date, text, text) TO authenticated;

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
DROP FUNCTION IF EXISTS public._payment_inbox_do_from_payment(integer);

COMMIT;
