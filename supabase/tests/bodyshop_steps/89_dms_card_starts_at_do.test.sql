-- DBL-0309: "Create from DMS" starts the card at Delivery order (insurance) or Collect payment (cash).
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE TEMP TABLE _results (n serial, name text, passed boolean);
GRANT ALL ON _results TO authenticated;
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;
CREATE TRIGGER t_reception_makes_card AFTER INSERT ON public.service_reception_entries FOR EACH ROW EXECUTE FUNCTION public.t_reception_makes_card();
CREATE TRIGGER t_card_gets_invoice AFTER INSERT ON public.bodyshop_repair_cards FOR EACH ROW EXECUTE FUNCTION public.t_card_gets_invoice();
INSERT INTO public.users (id, role) VALUES ('00000000-0000-4000-a000-000000000891', 'admin'), ('00000000-0000-4000-a000-000000000892', 'staff');
INSERT INTO public.employee_master (employee_code, employee_name) VALUES ('SA89', 'ADVISOR 89');
INSERT INTO public.test_dms_live VALUES
 ('JC-MBTPLT-JP1-2627-008901', 'INV1', '2026-12-08', 25488, 'THE ORIENTAL INSURANCE COMPANY LIMITED C/O A'),
 ('JC-MBTPLT-JP1-2627-008902', 'INV2', '2026-10-29', 11846.8, 'CASH CUSTOMER'),
 ('JC-MBTPLT-JP1-2627-008903', 'INV3', '2026-10-29', 500, NULL);
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000000891"}', true);
CREATE OR REPLACE FUNCTION pg_temp.make(p_jc text, p_pay text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.bodyshop_bootstrap_visit_from_dms_gap('RJ14DM' || right(p_jc, 4), p_jc, 'Nexon', 'SA89', 'OWNER', '9829000089', 'Walk-in',
    p_received_date => '2026-10-29', p_remark => 'missed card', p_payment_type => p_pay);
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END $$;
CREATE OR REPLACE FUNCTION pg_temp.card(p_jc text) RETURNS public.bodyshop_repair_cards LANGUAGE sql AS $$ SELECT * FROM public.bodyshop_repair_cards WHERE job_card_no = p_jc $$;

SELECT pg_temp.ok(pg_temp.make('JC-MBTPLT-JP1-2627-008901') = 'ok', 'insurance card made');
SELECT pg_temp.ok((SELECT step = 8 AND payment_type = 'insurance' AND customer_type = 'individual' FROM pg_temp.card('JC-MBTPLT-JP1-2627-008901')), 'insurance: at Delivery order');
SELECT pg_temp.ok((SELECT step_started_at > now() - interval '1 minute' AND received_at < '2026-10-30' FROM pg_temp.card('JC-MBTPLT-JP1-2627-008901')), 'step clock starts now, received on the DMS date');
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(direction = 'initial' AND from_step IS NULL AND to_step = 8 AND source = 'system' AND reason = 'Made from DMS (invoice INV1)')
  FROM bodyshop_step_moves WHERE repair_card_id = (SELECT id FROM pg_temp.card('JC-MBTPLT-JP1-2627-008901'))), 'one move only: started at step 8, made from DMS');
SELECT pg_temp.ok((SELECT claim_intimation_no IS NULL AND survey_date IS NULL AND qc_status IS DISTINCT FROM 'pass' AND do_amount IS NULL FROM pg_temp.card('JC-MBTPLT-JP1-2627-008901')), 'nothing made up for the skipped steps, DO empty');
SELECT pg_temp.ok(pg_temp.make('JC-MBTPLT-JP1-2627-008902') = 'ok', 'cash card made');
SELECT pg_temp.ok((SELECT step = 9 AND customer_type = 'cash' FROM pg_temp.card('JC-MBTPLT-JP1-2627-008902')), 'cash: at Collect payment');
SELECT pg_temp.ok(pg_temp.make('JC-MBTPLT-JP1-2627-008903') LIKE 'DMS does not say who pays%', 'payer unclear: must choose');
SELECT pg_temp.ok(pg_temp.make('JC-MBTPLT-JP1-2627-008903', 'insurance') = 'ok' AND (SELECT step = 8 FROM pg_temp.card('JC-MBTPLT-JP1-2627-008903')), 'payer chosen: insurance');
SELECT pg_temp.ok(pg_temp.make('JC-MBTPLT-JP1-2627-008904', 'cash') LIKE 'DMS has no live invoice%', 'no live invoice: refused');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM service_reception_entries WHERE jc_number = 'JC-MBTPLT-JP1-2627-008904'), 'refused: no reception entry left behind');
SELECT pg_temp.ok(pg_temp.make('JC-MBTPLT-JP1-2627-008901') LIKE 'a live repair card already exists%', 'same job card twice: refused');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM bodyshop_alert_log WHERE recipients = 'customer' AND repair_card_id IN (SELECT id FROM bodyshop_repair_cards WHERE reg_number LIKE 'RJ14DM%')), 'no customer message');
SELECT pg_temp.ok((SELECT payment_type = 'insurance' AND invoice_amount = 25488 FROM bodyshop_dms_card_preview('JC-MBTPLT-JP1-2627-008901')), 'preview');
-- a normal car in the same transaction afterwards is unaffected
INSERT INTO service_reception_entries (reg_number, jc_number, owner_name, owner_phone) VALUES ('RJ14NORMAL', 'JC-MBTPLT-JP1-2627-008909', 'N', '9829000090');
SELECT pg_temp.ok((SELECT payment_type IS NULL FROM pg_temp.card('JC-MBTPLT-JP1-2627-008909'))
  AND EXISTS (SELECT 1 FROM bodyshop_step_moves WHERE repair_card_id = (SELECT id FROM pg_temp.card('JC-MBTPLT-JP1-2627-008909')) AND direction = 'initial' AND to_step = 1 AND source = 'automation')
  AND EXISTS (SELECT 1 FROM bodyshop_alert_log WHERE repair_card_id = (SELECT id FROM pg_temp.card('JC-MBTPLT-JP1-2627-008909')) AND alert_type = 'customer_received'), 'normal card: step 1 and the received message as before');
-- the DO arrives: on to payment as for any car
SELECT set_config('bodyshop.operational_sync_active', '1', true);
UPDATE bodyshop_repair_cards SET current_stage = 17 WHERE job_card_no = 'JC-MBTPLT-JP1-2627-008901';
SELECT pg_temp.ok((SELECT step = 9 FROM pg_temp.card('JC-MBTPLT-JP1-2627-008901')), 'DO in: moves to Collect payment');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000000892"}', true);
SELECT pg_temp.ok(pg_temp.make('JC-MBTPLT-JP1-2627-008903', 'cash') LIKE 'permission denied%', 'no rights: refused');
SELECT pg_temp.ok(has_function_privilege('authenticated', 'public.bodyshop_dms_card_preview(text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.bodyshop_dms_card_preview(text)', 'EXECUTE'), 'grants');
\o
SELECT count(*) AS dms_card_checks_passed FROM _results WHERE passed;
ROLLBACK;
