-- DBL-0381: the invoice employee uses what the Repair Tracker says and the logins AI OS has already.
--   1. The script is told whether staff marked the parts entry as done; it then ticks "Parts Entry Complete?" in the DMS itself
--      (parts login; only when every part line is issued or cancelled).
--   2. PV: billing names of the insurers as on our PV invoices, same GSTIN and office as for EV. Mode stays as it is set.
--   3. Both employees sign in with the workshop login of their DMS and think with the account the other DMS employees use.
-- Safe to run twice. Rollback: supabase/sql_checks/rollback/bodyshop_ai_invoice_tracker_facts_rollback_DBL_0381.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.bodyshop_ai_invoice_read(p_task_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r public.bodyshop_ai_invoices := public.bodyshop_ai_invoice_mine(p_task_id); s public.bodyshop_ai_invoice_settings; k public.bodyshop_repair_cards; t public.ai_os_tasks; v_access jsonb;
BEGIN
  IF r.repair_card_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'This invoice is not open any more.'); END IF;
  SELECT * INTO s FROM public.bodyshop_ai_invoice_settings WHERE id = 1;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = r.repair_card_id;
  IF NOT s.enabled OR k.overall_status <> 'active' OR k.step <> 7 OR k.billed_amount IS NOT NULL THEN
    UPDATE public.bodyshop_ai_invoices SET status = CASE WHEN k.billed_amount IS NOT NULL THEN 'manual' ELSE 'needs_staff' END,
           message = CASE WHEN k.billed_amount IS NOT NULL THEN 'The invoice was saved by staff.' ELSE 'The car is not at step 7 any more.' END, updated_at = now() WHERE repair_card_id = r.repair_card_id;
    RETURN jsonb_build_object('ok', false, 'error', 'This car does not need the invoice any more.');
  END IF;
  UPDATE public.bodyshop_ai_invoices SET status = 'working', message = 'The invoice is being made in the DMS.', next_check_at = NULL, updated_at = now() WHERE repair_card_id = r.repair_card_id;
  SELECT * INTO t FROM public.ai_os_tasks WHERE id = p_task_id;
  SELECT a.access INTO v_access FROM public.ai_control_agent_registry a WHERE a.id = t.agent_id;
  RETURN jsonb_build_object('ok', true, 'card_id', k.id, 'mode', CASE r.vehicle_kind WHEN 'EV' THEN s.mode_ev ELSE s.mode_pv END, 'kind', r.vehicle_kind,
    'reg', upper(regexp_replace(coalesce(k.reg_number, ''), '[^A-Za-z0-9]', '', 'g')), 'jc', btrim(k.job_card_no), 'customer_name', k.customer_name, 'phone', k.customer_phone,
    'payment_type', coalesce(k.payment_type, 'insurance'), 'insurance_company', k.insurance_company, 'cash_enabled', s.cash_enabled,
    'labour_customer', k.final_labour_customer_amount, 'labour_insurance', k.final_labour_insurance_amount,
    'parts_entry_done', coalesce(k.reinspection_parts_entry_done, false), 'labour_code', CASE r.vehicle_kind WHEN 'EV' THEN s.ev_labour_code ELSE s.pv_labour_code END,
    'dealer_code', coalesce((SELECT nullif(btrim(e.dealer_code), '') FROM public.service_reception_entries e WHERE e.id = k.reception_entry_id), 'TATA_DEFAULT'),
    -- only logins that are saved and allowed for this employee
    'logins', coalesce((SELECT jsonb_object_agg(l.key, l.value) FROM jsonb_each_text(coalesce(v_access->'invoice_logins', '{}'::jsonb)) l
                          JOIN public.ai_os_credentials c ON c.name = l.value AND c.secret_set AND t.agent_id = ANY (c.agent_ids)), '{}'::jsonb), 'answers', r.answers,
    'rules', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'step', x.step, 'message', x.message, 'actions', x.actions, 'why', x.why) ORDER BY x.id)
                         FROM public.bodyshop_ai_invoice_rules x WHERE x.is_active AND x.vehicle_kind IN ('BOTH', r.vehicle_kind)), '[]'::jsonb),
    'insurers', coalesce((SELECT jsonb_agg(jsonb_build_object('account', i.account, 'gstin', i.gstin, 'pan', substr(i.gstin, 3, 10), 'app_words', i.app_words, 'sr_match', i.sr_match,
                         'address_search', i.address_search, 'address_match', i.address_match)) FROM public.bodyshop_ai_invoice_insurers i WHERE i.is_active AND i.vehicle_kind = r.vehicle_kind), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_ai_invoice_read(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_ai_invoice_read(uuid) TO service_role;

INSERT INTO public.bodyshop_ai_invoice_insurers (vehicle_kind, account, gstin, app_words, sr_match, address_search, address_match) VALUES
  ('PV', 'M/S ICICI LOMBARD GENERAL INSURANCE', '08AAACI7904G1ZN', '{icici}', 'ICICI', '10TH FLOOR, UNIT NO.1003*', '10TH FLOOR, UNIT NO.1003 TO 1008'),
  ('PV', 'M/S THE NEW INDIA ASSURANCE CO.LTD', '08AAACN4165C2ZQ', '{new india}', 'NEW INDIA', '2ND FLOOR ,NEHRU PLACE*', '2ND FLOOR ,NEHRU PLACE ,TONK ROAD JAIPUR'),
  ('PV', 'THE ORIENTAL INSURANCE COMPANY LIMITED', '08AAACT0627R3ZX', '{oriental}', 'ORIENTAL', 'NEW ATISH MARKET SUNNY*', 'NEW ATISH MARKET SUNNY MART +JAIPUR'),
  ('PV', 'M/S ROYAL SUNDARAM GEN.INSURANCE CO.LTD', '08AABCR7106G1ZJ', '{royal sundaram}', 'ROYAL SUNDARAM', '607-611*', '607-611 ?, *6(th|TH) FLOOR V-JAI CITY POINT'),
  ('PV', 'M/S BAJAJ GENERAL INSURANCE LIMITED', '08AABCB5730G1ZX', '{bajaj}', 'BAJAJ', '2ND AND 3RD FLOOR*HATHROI*', '2ND AND 3RD FLOOR 4 HATHROI FORT'),
  ('PV', 'HDFC ERGO GENERAL INSURANCE COMPANY LIMITED', '08AABCL5045N1Z8', '{hdfc}', 'HDFC', '2ND FLOOR, SF6 TO SF-12*', '2ND FLOOR, SF6 TO SF-12, GT GALLERIA'),
  ('PV', 'M/S UNIVERSAL SOMPO GENERAL INS.CO.LTD', '08AAACU8917F1Z6', '{sompo}', 'SOMPO', '29-B, WHITE SAPPHIRE*', '29-B, WHITE SAPPHIRE APARTMENT, GOVIND MARG'),
  ('PV', 'TATA AIG GENERAL INSURANCE COMPANY LIMITED', '08AABCT3518Q1ZW', '{tata aig}', 'TATA AIG', '1ST FLOOR, PLOT NO C 93*', '1ST FLOOR, PLOT NO C 93 & C 94, OFFICE NO -101-103'),
  ('PV', 'M/S UNITED INDIA INSURANCE CO.LTD', '08AAACU5552C1ZJ', '{united india}', 'UNITED INDIA', 'MOTOR DEALER BRANCH,*', 'MOTOR DEALER BRANCH,.*JAIPUR'),
  ('PV', 'M/S SBI GENERAL INSURANCE CO.LTD', '08AAMCS8857L1ZC', '{sbi}', 'SBI', '9 DWARIKA NIWAS*', '9 DWARIKA NIWAS KAILASHPURI'),
  ('PV', 'M/S CHOLA MS GIC LTD', '08AABCC6633K7ZD', '{chola,cholamandalam}', 'CHOLA', '7TH FLOOR, DC-2*', '7TH FLOOR, DC-2, SHOP NO'),
  ('PV', 'ACKO GENERAL INSURANCE LIMITED', '08AAOCA9055C1ZJ', '{acko}', 'ACKO', '2ND FLOOR, A-660*', '2ND FLOOR, A-660, PINK HIVE'),
  ('PV', 'NATIONAL INSURANCE COMPANY LIMITED', '08AAACN9967E1Z3', '{national insurance}', 'NATIONAL INS', 'JAIPUR BUSINESS OFFICE II*', 'JAIPUR BUSINESS OFFICE II 206'),
  ('PV', 'M/S IFFCO TOKIO GIC LTD.', '08AAACI7573H2ZB', '{iffco}', 'IFFCO', '3RD FLOOR*HANUMAN NAGAR*', 'HANUMAN NAGAR')
ON CONFLICT DO NOTHING;

UPDATE public.ai_control_agent_registry a
   SET provider = 'Cursor', model = 'composer-2.5',
       access = jsonb_set(jsonb_set(a.access, '{browser,credentials}', jsonb_build_array(v.login, v.dms || '-parts', v.dms || '-manager')), '{browser,login,credential}', to_jsonb(v.login))
  FROM (VALUES ('e7a0c0de-0373-4000-a000-000000000001'::uuid, 'tata-ev-dms', 'tata-ev-dms-workshop'),
               ('e7a0c0de-0373-4000-a000-000000000002'::uuid, 'tata-pv-dms', 'tata-pv-dms-workshop')) v(id, dms, login)
 WHERE a.id = v.id;
UPDATE public.ai_os_credentials c SET agent_ids = c.agent_ids || v.id
  FROM (VALUES ('e7a0c0de-0373-4000-a000-000000000001'::uuid, 'tata-ev-dms-workshop'),
               ('e7a0c0de-0373-4000-a000-000000000002'::uuid, 'tata-pv-dms-workshop')) v(id, login)
 WHERE c.name = v.login AND NOT (v.id = ANY (c.agent_ids));

COMMIT;
