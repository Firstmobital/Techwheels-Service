-- Rollback of DBL-0372. The two labour columns and their amounts are kept (staff typed them); the old one-amount function comes back.
BEGIN;
DROP TRIGGER IF EXISTS zzzz_bodyshop_ai_invoice_card ON public.bodyshop_repair_cards;
DROP TRIGGER IF EXISTS zz_bodyshop_ai_invoice_task ON public.ai_os_tasks;
UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(), error = 'AI invoice removed' WHERE input ? 'invoice_card_id' AND status = 'queued';
UPDATE public.ai_control_agent_registry SET status = 'paused', archived = true WHERE id IN ('e7a0c0de-0372-4000-a000-000000000001', 'e7a0c0de-0372-4000-a000-000000000002');
DROP FUNCTION IF EXISTS public.trg_bodyshop_ai_invoice_card(), public.trg_bodyshop_ai_invoice_task(), public.bodyshop_ai_invoice_act(integer, text, text),
  public.bodyshop_ai_invoice_done(uuid, text, date, numeric, text, text, text, bigint, text, numeric, numeric), public.bodyshop_ai_invoice_rule_result(uuid, bigint, boolean),
  public.bodyshop_ai_invoice_add_rule(uuid, text, text, jsonb, text), public.bodyshop_ai_invoice_result(uuid, text, text, jsonb), public.bodyshop_ai_invoice_note(uuid, text, text),
  public.bodyshop_ai_invoice_read(uuid), public.bodyshop_ai_invoice_mine(uuid), public.bodyshop_ai_invoice_wait(integer, text), public.bodyshop_ai_invoice_queue(integer, boolean, timestamptz),
  public.bodyshop_save_final_labour(integer, numeric, numeric, boolean);
DROP TABLE IF EXISTS public.bodyshop_ai_invoices, public.bodyshop_ai_invoice_rules, public.bodyshop_ai_invoice_insurers, public.bodyshop_ai_invoice_settings;
CREATE OR REPLACE FUNCTION public.bodyshop_save_reinspection_extras(p_card_id integer, p_parts_entry_done boolean, p_final_labour_amount numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_repair_cards WHERE id = p_card_id) THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_repair_cards WHERE id = p_card_id AND overall_status = 'active') THEN RETURN jsonb_build_object('ok', false, 'error', 'This repair is not active.'); END IF;
  IF NOT public.bodyshop_step_can_act(p_card_id, 6) THEN RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.'); END IF;
  IF p_parts_entry_done IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Say whether the parts entry is done.'); END IF;
  IF p_final_labour_amount IS NULL OR p_final_labour_amount < 0 OR p_final_labour_amount > 9999999999 THEN RETURN jsonb_build_object('ok', false, 'error', 'Enter the final labour amount (0 if none).'); END IF;
  UPDATE public.bodyshop_repair_cards SET reinspection_parts_entry_done = p_parts_entry_done, reinspection_final_labour_amount = round(p_final_labour_amount, 2) WHERE id = p_card_id;
  RETURN jsonb_build_object('ok', true);
END $$;
COMMIT;
