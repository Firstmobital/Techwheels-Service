-- DBL-0180 closure: golden claim 202601381392 → card 1206; ingestion-order independence (event 4757 must not break link).

DO $$
DECLARE
  v_key text := 'Go Digit|202601381392';
  v_card integer;
  v_action text;
BEGIN
  PERFORM public.refresh_insurance_recon_match(v_key);

  SELECT cs.repair_card_id, cs.action_code
  INTO v_card, v_action
  FROM public.insurance_recon_claim_status cs
  WHERE cs.match_key = v_key;

  IF v_card IS DISTINCT FROM 1206 THEN
    RAISE EXCEPTION 'FAIL dbl0180 golden card: expected 1206 got %', v_card;
  END IF;

  IF v_action = 'NO_CARD' THEN
    RAISE EXCEPTION 'FAIL dbl0180 golden action: still NO_CARD';
  END IF;

  IF public.insurance_recon_resolve_repair_card_for_match_key(v_key) IS DISTINCT FROM 1206 THEN
    RAISE EXCEPTION 'FAIL dbl0180 resolve_repair_card_for_match_key';
  END IF;

  PERFORM public.refresh_insurance_recon_match(v_key);
  SELECT cs.repair_card_id INTO v_card FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_key;
  IF v_card IS DISTINCT FROM 1206 THEN
    RAISE EXCEPTION 'FAIL dbl0180 idempotent refresh after re-ingest order';
  END IF;

  RAISE NOTICE 'OK dbl0180 golden claim 202601381392 linked to card % action %', v_card, v_action;
END;
$$;