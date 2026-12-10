-- DBL-0181 closure: cumulative partial payment (card 1627 / ICICI MOT18422616).

DO $$
DECLARE
  v_key text := 'ICICI Lombard|MOT18422616';
  v_main numeric;
  v_tds numeric;
  v_gst numeric;
  v_has boolean;
  v_card integer;
  v_sync jsonb;
  v_released numeric;
BEGIN
  PERFORM public.refresh_insurance_recon_match(v_key);

  SELECT repair_card_id INTO v_card
  FROM public.insurance_recon_claim_status WHERE match_key = v_key;
  v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, true, false);

  v_tds := public.sum_insurance_recon_effective_component(v_key, 'TDS');
  v_gst := public.sum_insurance_recon_effective_component(v_key, 'GST');
  v_has := public.bodyshop_recon_has_validated_payment_advice(v_key);
  v_main := coalesce(public.sum_insurance_recon_effective_component(v_key, 'MAIN'), 0);
  IF v_main <= 0.01 THEN
    v_main := coalesce((v_sync->'posted'->>'main')::numeric, 0);
  END IF;

  IF abs(coalesce(v_main, 0) - 10008.54) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0181/0182 ICICI MOT18422616 MAIN expected 10008.54 (net of TDS) got %', v_main;
  END IF;
  IF abs(coalesce(v_tds, 0) - 205) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0181 ICICI MOT18422616 TDS expected 205 got %', v_tds;
  END IF;
  IF coalesce(v_gst, 0) > 0.01 THEN
    RAISE EXCEPTION 'DBL-0181 ICICI MOT18422616 GST should be deferred/unpaid not %', v_gst;
  END IF;
  IF NOT v_has THEN
    RAISE EXCEPTION 'DBL-0181 ICICI MOT18422616 has_validated_payment_advice should be true';
  END IF;

  IF v_card IS DISTINCT FROM 1627 THEN
    RAISE EXCEPTION 'DBL-0181 golden card expected 1627 got %', v_card;
  END IF;

  IF coalesce((v_sync->'gaps'->>'main')::numeric, 0)
    + coalesce((v_sync->'gaps'->>'gst')::numeric, 0)
    + coalesce((v_sync->'gaps'->>'tds')::numeric, 0) > 0.005 THEN
    RAISE EXCEPTION 'DBL-0181 card 1627 dry-run gaps should be zero: %', v_sync->'gaps';
  END IF;
  RAISE NOTICE 'DBL-0181 card 1627 dry-run sync: %', v_sync;
END $$;

-- No blind map: base+deferred without DO corroboration must not create MAIN from extract alone.
DO $$
DECLARE
  v_sem jsonb;
BEGIN
  v_sem := public.insurance_recon_derive_mailbox_extract_semantics(
    jsonb_build_object(
      'base_amount_paid_labeled_raw', '5000',
      'deferred_gst_raw', '900'
    ),
    NULL, NULL, NULL
  );
  IF nullif(v_sem->>'main_inr', '') IS NOT NULL THEN
    RAISE EXCEPTION 'DBL-0181 blind map guard failed: main_inr=% without mail_do', v_sem->>'main_inr';
  END IF;

  v_sem := public.insurance_recon_derive_mailbox_extract_semantics(
    jsonb_build_object(
      'base_amount_paid_labeled_raw', '5000',
      'deferred_gst_raw', '900'
    ),
    NULL, NULL, 5900
  );
  IF abs((v_sem->>'main_inr')::numeric - 5000) > 0.01 THEN
    RAISE EXCEPTION 'DBL-0181 corroborated MAIN expected 5000 got %', v_sem->>'main_inr';
  END IF;
END $$;