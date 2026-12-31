-- Rollback of DBL-0381: the read function of DBL-0373 again, PV insurers out. The logins of the employees stay.
BEGIN;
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
    'labour_code', CASE r.vehicle_kind WHEN 'EV' THEN s.ev_labour_code ELSE s.pv_labour_code END,
    'dealer_code', coalesce((SELECT nullif(btrim(e.dealer_code), '') FROM public.service_reception_entries e WHERE e.id = k.reception_entry_id), 'TATA_DEFAULT'),
    -- only logins that are saved and allowed for this employee
    'logins', coalesce((SELECT jsonb_object_agg(l.key, l.value) FROM jsonb_each_text(coalesce(v_access->'invoice_logins', '{}'::jsonb)) l
                          JOIN public.ai_os_credentials c ON c.name = l.value AND c.secret_set AND t.agent_id = ANY (c.agent_ids)), '{}'::jsonb), 'answers', r.answers,
    'rules', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'step', x.step, 'message', x.message, 'actions', x.actions, 'why', x.why) ORDER BY x.id)
                         FROM public.bodyshop_ai_invoice_rules x WHERE x.is_active AND x.vehicle_kind IN ('BOTH', r.vehicle_kind)), '[]'::jsonb),
    'insurers', coalesce((SELECT jsonb_agg(jsonb_build_object('account', i.account, 'gstin', i.gstin, 'pan', substr(i.gstin, 3, 10), 'app_words', i.app_words, 'sr_match', i.sr_match,
                         'address_search', i.address_search, 'address_match', i.address_match)) FROM public.bodyshop_ai_invoice_insurers i WHERE i.is_active AND i.vehicle_kind = r.vehicle_kind), '[]'::jsonb));
END $$;
DELETE FROM public.bodyshop_ai_invoice_insurers WHERE vehicle_kind = 'PV';
COMMIT;
