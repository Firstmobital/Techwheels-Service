-- DBL-0272: cash customer liability without DO capture.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;

CREATE TEMP TABLE _results (n serial, name text, passed boolean);
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;

INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, received_at)
VALUES (801, 'JC-CASH-SETTLE-801', 'RJ99XX0801', 'Cash Test', 'JP1', 17, 'cash', '2026-12-01 10:00+05:30');

SELECT pg_temp.ok(
  public.bodyshop_card_payment_type(801) = 'cash',
  'payment type resolver: cash');

INSERT INTO public.bodyshop_settlements (repair_card_id, job_card_no, invoice_amount, invoice_date)
VALUES (801, 'JC-CASH-SETTLE-801', 14000, '2026-12-10');
PERFORM public.recalc_bodyshop_settlement((SELECT id FROM public.bodyshop_settlements WHERE repair_card_id = 801));

SELECT pg_temp.ok(
  (SELECT customer_settlement_kind FROM public.bodyshop_settlements WHERE repair_card_id = 801) = 'due',
  'recalc after invoice only: kind due');
SELECT pg_temp.ok(
  (SELECT customer_diff_amount FROM public.bodyshop_settlements WHERE repair_card_id = 801) = 14000,
  'customer_diff equals invoice');
SELECT pg_temp.ok(
  (SELECT customer_remaining_amount FROM public.bodyshop_settlements WHERE repair_card_id = 801) = 14000,
  'customer remaining equals invoice');

-- FOC: nothing to collect
INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, received_at)
VALUES (802, 'JC-FOC-SETTLE-802', 'RJ99XX0802', 'FOC Test', 'JP1', 17, 'foc', '2026-12-01 10:00+05:30');
INSERT INTO public.bodyshop_settlements (repair_card_id, job_card_no, invoice_amount, invoice_date)
VALUES (802, 'JC-FOC-SETTLE-802', 5000, '2026-12-10');
PERFORM public.recalc_bodyshop_settlement((SELECT id FROM public.bodyshop_settlements WHERE repair_card_id = 802));
SELECT pg_temp.ok(
  (SELECT customer_settlement_kind FROM public.bodyshop_settlements WHERE repair_card_id = 802) = 'none',
  'FOC invoiced: kind none');

ROLLBACK;