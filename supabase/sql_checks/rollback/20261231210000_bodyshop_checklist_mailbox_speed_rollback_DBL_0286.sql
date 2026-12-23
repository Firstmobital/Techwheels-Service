-- Rollback DBL-0286: the functions as they were in production on 2026-12-23.
CREATE OR REPLACE FUNCTION public.bodyshop_step_checklist(p_card_id integer, p_step integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  k public.bodyshop_repair_cards;
  v_step integer;
  v_items jsonb;
  it jsonb;
  v_pt text;
  v_auto boolean;
  ci public.bodyshop_step_checklist_items;
  out jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;   -- RLS applies
  IF NOT FOUND THEN RAISE EXCEPTION 'Repair card % not found', p_card_id; END IF;
  v_step := coalesce(p_step, k.step, 1);
  v_pt := coalesce(k.payment_type, 'insurance');
  SELECT required_items INTO v_items FROM public.bodyshop_step_settings WHERE step = v_step;
  FOR it IN SELECT * FROM jsonb_array_elements(coalesce(v_items, '[]'::jsonb)) LOOP
    IF it ? 'applies_to' AND NOT (it->'applies_to') ? v_pt THEN CONTINUE; END IF;
    IF it->>'off' = 'true' THEN CONTINUE; END IF;   -- switched off in Settings (kept so it can be switched back on)
    v_auto := public.bodyshop_step_item_auto(k, it->>'key');
    ci := NULL;
    SELECT * INTO ci FROM public.bodyshop_step_checklist_items x
     WHERE x.repair_card_id = k.id AND x.step = v_step AND x.item_key = it->>'key';
    out := out || jsonb_build_array(jsonb_build_object(
      'key', it->>'key',
      'label', it->>'label',
      'hint', coalesce(it->>'hint', ''),
      'auto', v_auto IS NOT NULL,
      'done', coalesce(v_auto, ci.done, false),
      'value', ci.value,
      'file_url', ci.file_url,
      'done_by', ci.done_by,
      'done_at', ci.done_at));
  END LOOP;
  RETURN jsonb_build_object('repair_card_id', k.id, 'step', v_step, 'items', out);
END $function$;

CREATE OR REPLACE FUNCTION public.bodyshop_mailbox_do(p_card_id integer)
 RETURNS TABLE(event_id bigint, claim_no text, insurer text, do_amount numeric, email_date date, email_subject text, matched_by text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT e.id, coalesce(e.claim_raw, e.claim_norm), e.insurer,
         coalesce(e.do_amount_inr, s.mail_do_inr), coalesce(e.email_date_ist, e.ingested_at::date), e.email_subject,
         CASE WHEN s.repair_card_id = c.id THEN 'matcher' ELSE 'claim_no' END
    FROM public.bodyshop_repair_cards c
    JOIN public.insurance_recon_events e ON e.event_type = 'insurance_do'
    LEFT JOIN public.insurance_recon_claim_status s ON s.match_key = e.match_key
   WHERE c.id = p_card_id
     AND (s.repair_card_id = c.id OR e.claim_norm = public.normalize_insurance_claim_no(c.claim_intimation_no))
   ORDER BY e.ingested_at DESC
   LIMIT 1 $function$;
