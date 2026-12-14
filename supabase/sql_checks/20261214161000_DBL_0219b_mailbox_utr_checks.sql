DO $$
DECLARE
  v_utr text;
  v_action text;
BEGIN
  v_utr := public.insurance_recon_extract_utr_from_text('NFT-/XUTR/DEUTH00634602665X');
  IF coalesce(v_utr, '') IS DISTINCT FROM 'DEUTH00634602665X' THEN
    RAISE EXCEPTION 'extract expected DEUTH00634602665X, got %', v_utr;
  END IF;

  v_utr := public.insurance_recon_resolve_advice_utr('Tata AIG|TP20043762');
  IF coalesce(v_utr, '') IS DISTINCT FROM 'DEUTH00634602665X' THEN
    RAISE EXCEPTION 'resolve_advice_utr TP20043762 expected DEUTH00634602665X, got %', v_utr;
  END IF;

  PERFORM public.refresh_insurance_recon_match('Tata AIG|TP20043762');

  SELECT action_code INTO v_action
  FROM public.insurance_recon_claim_status
  WHERE match_key = 'Tata AIG|TP20043762';

  IF v_action IS DISTINCT FROM 'OK' THEN
    RAISE EXCEPTION 'TP20043762 expected OK after UTR resolve, got %', v_action;
  END IF;

  RAISE NOTICE 'DBL-0219b mailbox UTR checks passed';
END $$;