-- Rollback of DBL-0295: stops the daily posting and brings back the DBL-0294 function. Entries already posted stay.
BEGIN;
SELECT cron.unschedule('payment-inbox-auto-post');
DROP PROCEDURE IF EXISTS public.payment_inbox_auto_post();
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
DROP FUNCTION IF EXISTS public._payment_inbox_apply_clear(integer[], boolean);
DELETE FROM public.insurance_recon_settings WHERE key IN ('payment_inbox_auto_post', 'payment_inbox_auto_post_last');
COMMIT;
