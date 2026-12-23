-- DBL-0286: two slow calls of the bodyshop car page. Same results, less work.
-- No table, policy, permission or data change; both stay SECURITY INVOKER, so card RLS still applies.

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
  v_saved jsonb;
  it jsonb;
  v_pt text;
  v_auto boolean;
  ci jsonb;
  out jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;   -- RLS applies
  IF NOT FOUND THEN RAISE EXCEPTION 'Repair card % not found', p_card_id; END IF;
  v_step := coalesce(p_step, k.step, 1);
  v_pt := coalesce(k.payment_type, 'insurance');
  SELECT required_items INTO v_items FROM public.bodyshop_step_settings WHERE step = v_step;
  -- DBL-0286: read the saved ticks once (was one permission-checked query per item)
  SELECT jsonb_object_agg(x.item_key, to_jsonb(x)) INTO v_saved FROM public.bodyshop_step_checklist_items x
   WHERE x.repair_card_id = k.id AND x.step = v_step;
  FOR it IN SELECT * FROM jsonb_array_elements(coalesce(v_items, '[]'::jsonb)) LOOP
    IF it ? 'applies_to' AND NOT (it->'applies_to') ? v_pt THEN CONTINUE; END IF;
    IF it->>'off' = 'true' THEN CONTINUE; END IF;   -- switched off in Settings (kept so it can be switched back on)
    v_auto := public.bodyshop_step_item_auto(k, it->>'key');
    ci := v_saved->(it->>'key');
    out := out || jsonb_build_array(jsonb_build_object(
      'key', it->>'key',
      'label', it->>'label',
      'hint', coalesce(it->>'hint', ''),
      'auto', v_auto IS NOT NULL,
      'done', coalesce(v_auto, (ci->>'done')::boolean, false),
      'value', ci->'value',
      'file_url', ci->'file_url',
      'done_by', ci->'done_by',
      'done_at', ci->'done_at'));
  END LOOP;
  RETURN jsonb_build_object('repair_card_id', k.id, 'step', v_step, 'items', out);
END $function$;

-- Same answer as before; the two ways to match are now two index lookups instead of a read of every DO email.
CREATE OR REPLACE FUNCTION public.bodyshop_mailbox_do(p_card_id integer)
 RETURNS TABLE(event_id bigint, claim_no text, insurer text, do_amount numeric, email_date date, email_subject text, matched_by text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_id integer;
  v_claim text;
BEGIN
  SELECT c.id, public.normalize_insurance_claim_no(c.claim_intimation_no) INTO v_id, v_claim
    FROM public.bodyshop_repair_cards c WHERE c.id = p_card_id;   -- RLS applies
  IF v_id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT z.id, z.claim, z.ins, z.amt, z.dt, z.subj, z.how
    FROM (
      SELECT e.id, coalesce(e.claim_raw, e.claim_norm) claim, e.insurer ins, coalesce(e.do_amount_inr, s.mail_do_inr) amt,
             coalesce(e.email_date_ist, e.ingested_at::date) dt, e.email_subject subj, 'matcher'::text how, e.ingested_at
        FROM public.insurance_recon_claim_status s
        JOIN public.insurance_recon_events e ON e.match_key = s.match_key
       WHERE s.repair_card_id = v_id AND e.event_type = 'insurance_do'
      UNION ALL
      SELECT e.id, coalesce(e.claim_raw, e.claim_norm), e.insurer, coalesce(e.do_amount_inr, s.mail_do_inr),
             coalesce(e.email_date_ist, e.ingested_at::date), e.email_subject, 'claim_no', e.ingested_at
        FROM public.insurance_recon_events e
        LEFT JOIN public.insurance_recon_claim_status s ON s.match_key = e.match_key
       WHERE e.claim_norm = v_claim AND e.event_type = 'insurance_do' AND s.repair_card_id IS DISTINCT FROM v_id
    ) z
   ORDER BY z.ingested_at DESC
   LIMIT 1;
END $function$;
