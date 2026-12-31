-- DBL-0388: the invoice employee can save the invoice of a cash car on the car (was refused by the old 18-stage guard).
-- Also: the delay reason is written on the tab where the DMS lets it be written (Job Card Invoice).
-- Rollback: bodyshop_ai_invoice_done as in DBL-0373.
BEGIN;
CREATE OR REPLACE FUNCTION public.bodyshop_ai_invoice_done(p_task_id uuid, p_number text, p_date date, p_amount numeric, p_irn text, p_path text, p_file text, p_bytes bigint, p_account text, p_labour numeric, p_parts numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE r public.bodyshop_ai_invoices := public.bodyshop_ai_invoice_mine(p_task_id); k public.bodyshop_repair_cards; v_by text; v_id bigint; v_old text; v_dealer text;
BEGIN
  IF r.repair_card_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'This invoice is not open any more.'); END IF;
  IF coalesce(p_number, '') !~ '^[A-Z]{4,}\d{6,}$' OR p_date IS NULL OR coalesce(p_amount, 0) <= 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'Invoice number, date or amount is not right.'); END IF;
  IF p_path NOT LIKE '%/service-advisor-bodyshop-docs/' || r.repair_card_id || '/doc_invoice/%' THEN RETURN jsonb_build_object('ok', false, 'error', 'The invoice copy is in the wrong folder.'); END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = r.repair_card_id FOR UPDATE;
  IF k.overall_status <> 'active' THEN RETURN jsonb_build_object('ok', false, 'error', 'This repair is not active.'); END IF;
  v_id := public._bodyshop_ensure_settlement(k.id);
  SELECT invoice_number INTO v_old FROM public.bodyshop_settlements WHERE id = v_id;
  IF btrim(coalesce(v_old, '')) NOT IN ('', p_number) THEN RETURN jsonb_build_object('ok', false, 'error', 'The car already has invoice ' || v_old || '.'); END IF;
  SELECT 'AI: ' || a.name INTO v_by FROM public.ai_os_tasks t JOIN public.ai_control_agent_registry a ON a.id = t.agent_id WHERE t.id = p_task_id;
  UPDATE public.bodyshop_settlements
     SET invoice_number = p_number, invoice_date = p_date, invoice_amount = p_amount, invoice_labour_amount = coalesce(p_labour, invoice_labour_amount),
         invoice_spares_amount = coalesce(p_parts, invoice_spares_amount), invoice_account = coalesce(p_account, invoice_account), invoice_source = 'manual', updated_by = v_by, updated_at = now()
   WHERE id = v_id;
  -- Cash: no DO from an insurer, so it is 0, like "Save invoice" does (upsert_bodyshop_settlement_header).
  IF k.payment_type = 'cash' THEN
    UPDATE public.bodyshop_settlements SET do_amount = coalesce(do_amount, 0), do_status = 'received' WHERE id = v_id;
  END IF;
  -- The old 18-stage guard still has a cash car at stage 14 when it is at step 7. The invoice exists: this one field is written past the guard.
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  UPDATE public.bodyshop_repair_cards SET parts_entry_status = 'billed', updated_at = now() WHERE id = k.id;
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '0', true);
  SELECT coalesce(nullif(btrim(e.dealer_code), ''), 'TATA_DEFAULT') INTO v_dealer FROM public.service_reception_entries e WHERE e.id = k.reception_entry_id;
  INSERT INTO public.bodyshop_repair_card_documents AS d (dealer_code, repair_card_id, reception_entry_id, reg_number, doc_key, storage_bucket, storage_path, file_name, content_type, file_size_bytes, uploaded_by, uploaded_at)
  VALUES (coalesce(v_dealer, 'TATA_DEFAULT'), k.id, k.reception_entry_id, k.reg_number, 'doc_invoice', 'autodoc', p_path, p_file, 'application/pdf', p_bytes, v_by, now())
  ON CONFLICT (repair_card_id, doc_key) DO UPDATE SET storage_bucket = excluded.storage_bucket, storage_path = excluded.storage_path, file_name = excluded.file_name, content_type = excluded.content_type,
     file_size_bytes = excluded.file_size_bytes, drive_url = NULL, drive_file_id = NULL, uploaded_by = excluded.uploaded_by, uploaded_at = now(), updated_at = now();
  PERFORM public.recalc_bodyshop_settlement(v_id);
  UPDATE public.bodyshop_ai_invoices SET status = 'done', message = 'Invoice ' || p_number || ' was made and saved.', question = NULL, invoice_number = p_number, invoice_amount = p_amount, irn = p_irn,
         waiting_since = NULL, wait_checks = 0, updated_at = now() WHERE repair_card_id = k.id;
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_ai_invoice_done(uuid, text, date, numeric, text, text, text, bigint, text, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_ai_invoice_done(uuid, text, date, numeric, text, text, text, bigint, text, numeric, numeric) TO service_role;
UPDATE public.bodyshop_ai_invoice_rules
   SET actions = '[{"op":"set_field","tab":"Job Card Invoice","label":"Delay Reason","value":"Awaiting Insurance Approval"},{"op":"save"}]'::jsonb,
       why = 'The DMS wants a delay reason on older job cards. Owner''s standing answer. It is locked on Performed Jobs, open on Job Card Invoice.'
 WHERE source = 'built_in' AND step = 'close' AND actions->0->>'label' = 'Delay Reason';
COMMIT;
