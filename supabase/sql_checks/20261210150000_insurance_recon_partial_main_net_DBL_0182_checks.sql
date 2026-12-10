-- DBL-0182: gross stated-base partial MAIN is net of TDS for DO bridge.

DO $$
DECLARE
  v_main numeric;
  v_tds numeric;
  v_sum numeric;
  v_do numeric := 12052;
  v_due numeric;
  v_sync jsonb;
BEGIN
  PERFORM public.refresh_insurance_recon_match('ICICI Lombard|MOT18422616');

  v_sync := public.sync_bodyshop_insurance_recon_for_card(1627, true, false);
  v_tds := public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'TDS');
  v_main := coalesce(public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'MAIN'), 0);
  IF v_main <= 0.01 THEN
    v_main := coalesce((v_sync->'posted'->>'main')::numeric, 0);
  END IF;
  v_sum := coalesce(v_main, 0) + coalesce(v_tds, 0);

  IF abs(v_main - 10008.54) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0182 MAIN net expected 10008.54 got %', v_main;
  END IF;
  IF abs(v_tds - 205) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0182 TDS expected 205 got %', v_tds;
  END IF;
  IF abs(v_sum - 10213.54) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0182 gross tranche MAIN+TDS expected 10213.54 got %', v_sum;
  END IF;
  IF abs(v_do - v_sum - 1838.46) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0182 DO bridge: DO should equal gross tranche + deferred GST';
  END IF;

  SELECT s.insurance_due_amount INTO v_due
  FROM public.bodyshop_settlements s WHERE s.repair_card_id = 1627 ORDER BY id DESC LIMIT 1;
  IF abs(coalesce(v_due, 0) - 1838.46) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0182 card 1627 insurance_due expected 1838.46 (deferred GST) got %', v_due;
  END IF;
END $$;