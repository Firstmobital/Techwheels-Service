-- DBL-0297. Payment Inbox: the clear insurer payment matches (DBL-0294) are posted by themselves once a day, at 6 am.
-- Asked for by the user on 2026-12-24, for clear matches only, knowing of the suspension in DBL-0277.
-- The older mail reconciliation stays suspended. Payments that are not clear, or that a person has undone, are never touched.
-- Applied to production as payment_inbox_auto_post_DBL_0295; renumbered because DBL-0295 was taken by another change.
-- Stop:  UPDATE public.insurance_recon_settings SET value = 'off' WHERE key = 'payment_inbox_auto_post';
-- Last run: key 'payment_inbox_auto_post_last'.
-- Rollback: supabase/sql_checks/rollback/20261231290000_payment_inbox_auto_post_rollback_DBL_0297.sql

BEGIN;

CREATE OR REPLACE FUNCTION public._payment_inbox_apply_clear(p_card_ids integer[], p_auto boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET row_security TO 'off' AS $function$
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
REVOKE ALL ON FUNCTION public._payment_inbox_apply_clear(integer[], boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.payment_inbox_apply_clear_matches(p_card_ids integer[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET row_security TO 'off' AS $function$
BEGIN
  PERFORM public._payment_inbox_require(true);
  RETURN public._payment_inbox_apply_clear(p_card_ids, false);
END $function$;

INSERT INTO public.insurance_recon_settings (key, value) VALUES ('payment_inbox_auto_post', 'on') ON CONFLICT (key) DO NOTHING;

-- Once a day. Each group of files is saved on its own; what is left after 90 seconds waits for the next day.
CREATE OR REPLACE PROCEDURE public.payment_inbox_auto_post()
LANGUAGE plpgsql AS $procedure$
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
REVOKE ALL ON PROCEDURE public.payment_inbox_auto_post() FROM PUBLIC, anon, authenticated;

-- 6:00 am India time (cron runs on GMT)
SELECT cron.schedule('payment-inbox-auto-post', '30 0 * * *', 'CALL public.payment_inbox_auto_post()');

COMMIT;
