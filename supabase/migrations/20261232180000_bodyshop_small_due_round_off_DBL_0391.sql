-- DBL-0391. Bodyshop files with less than Rs 500 left to collect are rounded off by themselves, every day at 6:20 am.
-- Asked for by the owner on 2026-12-31: Bodyshop only, the open files of that day at once, new ones 15 days after the last payment.
-- Insurer part: a WAIVER line (as in write_off_bodyshop_do_residual). Customer part: a customer discount. No cash entry.
-- Left alone: files whose insurer due and customer due (each on its own, a customer overpayment hides neither) make Rs 500 or more,
--   files without an invoice, files on which nothing was received, files with a payment in the Payment Inbox that is still open,
--   and files on which a person has taken back a write-off or discount.
-- Stop:  UPDATE public.insurance_recon_settings SET value = 'off' WHERE key = 'bodyshop_small_due_round_off';
-- Last run: key 'bodyshop_small_due_round_off_last'.
-- Rollback: supabase/sql_checks/rollback/bodyshop_small_due_round_off_rollback_DBL_0391.sql

BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public._bodyshop_small_due_files(p_wait_days integer DEFAULT 15, p_below numeric DEFAULT 500)
RETURNS TABLE (repair_card_id integer, insurer_due numeric, customer_due numeric, last_paid date)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET row_security TO 'off' AS $function$
  WITH inbox AS MATERIALIZED (
    SELECT DISTINCT r.card_id
      FROM jsonb_to_recordset(public._payment_inbox_cached('disbursements')) AS r(card_id integer, state text)
     WHERE r.card_id IS NOT NULL AND r.state IN ('not_posted', 'check', 'held')
  )
  SELECT s.repair_card_id, d.ins, d.cust, p.last_paid
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
    CROSS JOIN LATERAL (SELECT greatest(coalesce(s.insurance_due_amount, 0), 0) AS ins,
                               CASE WHEN s.customer_settlement_kind = 'due' THEN greatest(coalesce(s.customer_remaining_amount, 0), 0) ELSE 0 END AS cust) d
    CROSS JOIN LATERAL (
      SELECT max(greatest(l.txn_date, (l.created_at AT TIME ZONE 'Asia/Kolkata')::date)) AS last_paid
        FROM public.bodyshop_settlement_lines l
       WHERE l.settlement_id = s.id AND NOT l.is_reversed AND l.line_type IN ('do_component', 'receipt')) p
   WHERE coalesce(c.overall_status, '') <> 'cancelled'
     AND s.invoice_amount > 0
     AND s.outstanding_amount > 0
     AND d.ins + d.cust > 0 AND d.ins + d.cust < p_below
     AND p.last_paid <= (now() AT TIME ZONE 'Asia/Kolkata')::date - p_wait_days
     AND NOT EXISTS (SELECT 1 FROM inbox i WHERE i.card_id = s.repair_card_id)
     AND NOT EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines l
                      WHERE l.settlement_id = s.id AND l.line_type = 'waiver' AND l.is_reversed)
     AND NOT EXISTS (SELECT 1 FROM public.accounts_customer_discounts x
                      WHERE x.source = 'bodyshop' AND x.source_id = s.repair_card_id AND x.reversed_at IS NOT NULL)
$function$;
REVOKE ALL ON FUNCTION public._bodyshop_small_due_files(integer, numeric) FROM PUBLIC, anon, authenticated;

-- One file. Reads the dues again under the file's lock; saves both parts or nothing. Returns the amount rounded off.
CREATE OR REPLACE FUNCTION public._bodyshop_round_off_small_due(p_card_id integer, p_below numeric DEFAULT 500)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET row_security TO 'off' AS $function$
DECLARE
  c_actor constant text := 'small-due-auto@system';
  c_remark constant text := 'Automatic round-off: less than Rs 500 left on the file';
  s public.bodyshop_settlements%ROWTYPE; v_id bigint; v_ins numeric; v_cust numeric; v_disc bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(883421, p_card_id);
  PERFORM pg_advisory_xact_lock(hashtext('bodyshop:' || p_card_id::text));
  PERFORM set_config('bodyshop.insurance_recon_defer', '1', true);
  SELECT id INTO v_id FROM public.bodyshop_settlements WHERE repair_card_id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  PERFORM public.recalc_bodyshop_settlement(v_id);
  SELECT * INTO s FROM public.bodyshop_settlements WHERE id = v_id;
  v_ins := greatest(coalesce(s.insurance_due_amount, 0), 0);
  v_cust := CASE WHEN s.customer_settlement_kind = 'due' THEN greatest(coalesce(s.customer_remaining_amount, 0), 0) ELSE 0 END;
  IF v_ins + v_cust <= 0 OR v_ins + v_cust >= p_below THEN RETURN 0; END IF;

  IF v_ins > 0 THEN
    INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, txn_date, reference, remarks, actor_email)
    VALUES (v_id, p_card_id, 'insurance', 'waiver', 'WAIVER', v_ins, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'Write-off (not cash)', c_remark, c_actor);
  END IF;
  IF v_cust > 0 THEN
    INSERT INTO public.accounts_customer_discounts (source, source_id, amount, approved_by_name, remark, entered_by_name)
    VALUES ('bodyshop', p_card_id, v_cust, 'Owner rule: below Rs 500', c_remark, 'Automatic round-off')
    RETURNING id INTO v_disc;
    PERFORM public.accounts_audit('customer_discount', v_disc::text, NULL, 'apply', NULL,
      jsonb_build_object('repair_card_id', p_card_id, 'amount', v_cust, 'approved_by', 'Owner rule: below Rs 500', 'remark', c_remark));
  END IF;
  UPDATE public.bodyshop_settlements SET updated_by = c_actor WHERE id = v_id;
  PERFORM public.recalc_bodyshop_settlement(v_id);

  SELECT * INTO s FROM public.bodyshop_settlements WHERE id = v_id;
  IF coalesce(s.insurance_due_amount, 0) <> 0 OR coalesce(s.outstanding_amount, 0) <> 0 THEN
    RAISE EXCEPTION 'File % still shows % after the round-off', p_card_id, s.outstanding_amount;
  END IF;
  RETURN v_ins + v_cust;
END $function$;
REVOKE ALL ON FUNCTION public._bodyshop_round_off_small_due(integer, numeric) FROM PUBLIC, anon, authenticated;

INSERT INTO public.insurance_recon_settings (key, value) VALUES ('bodyshop_small_due_round_off', 'on') ON CONFLICT (key) DO NOTHING;

-- Each file is saved on its own; what is left after 90 seconds waits for the next day.
CREATE OR REPLACE PROCEDURE public.bodyshop_small_due_round_off(p_wait_days integer DEFAULT 15)
LANGUAGE plpgsql AS $procedure$
DECLARE
  v_from timestamptz := clock_timestamp(); v_cards integer[]; v_card integer; v_amt numeric; v_err text;
  v_files integer := 0; v_total numeric := 0; v_errors jsonb := '[]'::jsonb; v_seen integer := 0;
BEGIN
  IF (SELECT s.value FROM public.insurance_recon_settings s WHERE s.key = 'bodyshop_small_due_round_off') IS DISTINCT FROM 'on' THEN RETURN; END IF;
  SELECT coalesce(array_agg(f.repair_card_id ORDER BY f.repair_card_id), '{}') INTO v_cards FROM public._bodyshop_small_due_files(p_wait_days) f;
  FOREACH v_card IN ARRAY v_cards LOOP
    EXIT WHEN clock_timestamp() > v_from + interval '90 seconds';
    v_seen := v_seen + 1; v_err := NULL; v_amt := 0;
    BEGIN
      v_amt := public._bodyshop_round_off_small_due(v_card);
    EXCEPTION WHEN others THEN
      v_err := left(SQLERRM, 200);
    END;
    IF v_err IS NOT NULL THEN
      v_errors := v_errors || jsonb_build_object('card_id', v_card, 'message', v_err);
    ELSIF v_amt > 0 THEN
      v_files := v_files + 1; v_total := v_total + v_amt;
    END IF;
    COMMIT;
  END LOOP;
  INSERT INTO public.insurance_recon_settings AS s (key, value, updated_at)
  VALUES ('bodyshop_small_due_round_off_last', jsonb_build_object('at', v_from, 'wait_days', p_wait_days, 'files', v_files, 'amount', v_total,
          'errors', v_errors, 'files_left', cardinality(v_cards) - v_seen)::text, now())
  ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
END $procedure$;
REVOKE ALL ON PROCEDURE public.bodyshop_small_due_round_off(integer) FROM PUBLIC, anon, authenticated;

-- 6:20 am India time, after the 6:00 am posting of insurer payments (cron runs on GMT)
SELECT cron.schedule('bodyshop-small-due-round-off', '50 0 * * *', 'CALL public.bodyshop_small_due_round_off()');

COMMIT;
