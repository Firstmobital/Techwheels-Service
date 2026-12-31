-- Made-up files, mails and payments for the Payment Inbox tests (DBL-0343, DBL-0344). Only for a local or test database.
-- Included by the tests inside a transaction that is rolled back.
SET LOCAL session_replication_role = replica;
INSERT INTO public.users (id, email, role, is_active) VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'test-admin@example.invalid', 'admin', true),
  ('00000000-0000-4000-8000-0000000000a2', 'test-accounts@example.invalid', 'staff', true),
  ('00000000-0000-4000-8000-0000000000a3', 'test-nobody@example.invalid', 'staff', true),
  ('00000000-0000-4000-8000-0000000000a4', 'test-viewer@example.invalid', 'staff', true);
INSERT INTO public.modules (name, label) SELECT 'accounts', 'Accounts' WHERE NOT EXISTS (SELECT 1 FROM public.modules WHERE name = 'accounts');
INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify)
SELECT u.id, m.id, true, u.modify FROM public.modules m, (VALUES ('00000000-0000-4000-8000-0000000000a2'::uuid, true), ('00000000-0000-4000-8000-0000000000a4', false)) u(id, modify)
 WHERE m.name = 'accounts';

CREATE FUNCTION pg_temp.sign_in(p_who text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-0000000000' || p_who, 'email', 'test-' || p_who || '@example.invalid', 'role', 'authenticated')::text, true)
$$;
-- p_step 8: the DO step, before delivery
CREATE FUNCTION pg_temp.file(p_id integer, p_reg text, p_claim text, p_insurer text, p_do numeric, p_invoice numeric, p_status text DEFAULT 'active') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, claim_intimation_no, insurance_company, overall_status, step, received_at, customer_type, payment_type, do_amount, billed_amount)
  VALUES (p_id, 'JC-TEST-' || p_id, p_reg, 'Test Customer', p_claim, p_insurer, p_status, 8, now() - interval '30 days', 'individual', 'insurance', p_do, p_invoice);
  INSERT INTO public.bodyshop_settlements (repair_card_id, job_card_no, invoice_number, invoice_amount, do_amount, do_status, insurance_due_amount, do_payment_status)
  VALUES (p_id, 'JC-TEST-' || p_id, 'INV-' || p_id, p_invoice, p_do, 'received', p_do, 'pending');
$$;
CREATE FUNCTION pg_temp.pay(p_id bigint, p_reg text, p_claim text, p_insurer text, p_net numeric, p_gst numeric, p_tds numeric, p_utr text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.insurance_recon_events (id, source_event_id, event_type, insurer, claim_raw, claim_norm, match_key, vehicle, net_inr, gst_inr, tds_inr, utr, payment_date, email_subject, source_email_received_at)
  OVERRIDING SYSTEM VALUE VALUES (p_id, 'test:' || p_id, 'payment_advisory', p_insurer, p_claim, public.normalize_insurance_claim_no(p_claim), p_insurer || '|' || public.normalize_insurance_claim_no(p_claim), p_reg,
          p_net, p_gst, p_tds, p_utr, current_date - 2, 'Payment advice ' || p_id, now() - interval '2 days')
$$;
CREATE FUNCTION pg_temp.do_mail(p_id bigint, p_reg text, p_claim text, p_insurer text, p_amount numeric, p_days integer, p_facts jsonb DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.insurance_recon_events (id, source_event_id, event_type, insurer, claim_raw, claim_norm, match_key, vehicle, do_amount_inr, email_subject, source_email_received_at, payload)
  OVERRIDING SYSTEM VALUE VALUES (p_id, 'test:' || p_id, 'insurance_do', p_insurer, p_claim, public.normalize_insurance_claim_no(p_claim), p_insurer || '|' || public.normalize_insurance_claim_no(p_claim), p_reg,
          p_amount, 'Delivery order ' || p_id, now() - make_interval(days => p_days), jsonb_build_object('extracted_payment', jsonb_build_object('source_facts', coalesce(p_facts, '{}'::jsonb))))
$$;
CREATE FUNCTION pg_temp.ok(p_what text, p_is boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_is IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_what; END IF;
  RAISE NOTICE 'ok  %', p_what;
END $$;
-- runs a statement that must be refused with a message like p_like
CREATE FUNCTION pg_temp.refused(p_what text, p_sql text, p_like text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM !~* p_like THEN RAISE EXCEPTION 'FAIL %: refused for another reason: %', p_what, SQLERRM; END IF;
    RAISE NOTICE 'ok  % (%)', p_what, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL %: was not refused', p_what;
END $$;
