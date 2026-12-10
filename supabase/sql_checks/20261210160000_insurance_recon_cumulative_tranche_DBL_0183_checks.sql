-- DBL-0183: tranche dedup + DO net-of-TDS (Royal Sundaram PV01341057).

DO $$
DECLARE
  v_main numeric;
  v_tds numeric;
  v_sum numeric;
  v_do numeric := 281134;
BEGIN
  PERFORM public.refresh_insurance_recon_match('Royal Sundaram|PV01341057');

  v_main := public.sum_insurance_recon_effective_component('Royal Sundaram|PV01341057', 'MAIN');
  v_tds := public.sum_insurance_recon_effective_component('Royal Sundaram|PV01341057', 'TDS');
  v_sum := coalesce(v_main, 0) + coalesce(v_tds, 0);

  IF coalesce(public.sum_insurance_recon_partial_advisory_component('Royal Sundaram|PV01341057', 'MAIN'), 0) > 0.01 THEN
    RAISE EXCEPTION 'DBL-0183 RSGL partial MAIN should be 0 after supersede got %',
      public.sum_insurance_recon_partial_advisory_component('Royal Sundaram|PV01341057', 'MAIN');
  END IF;

  IF abs(v_main - (v_do - 720)) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0183 RSGL MAIN expected % got %', v_do - 720, v_main;
  END IF;
  IF abs(v_tds - 720) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0183 RSGL TDS expected 720 got %', v_tds;
  END IF;
  IF abs(v_sum - v_do) > 0.02 THEN
    RAISE EXCEPTION 'DBL-0183 RSGL MAIN+TDS should equal DO';
  END IF;
END $$;

-- Dry-run ledger immutability on card 1627 (no settlement line changes).
DO $$
DECLARE
  v_before jsonb;
  v_after jsonb;
  v_sync jsonb;
BEGIN
  SELECT jsonb_object_agg(component, amount) INTO v_before
  FROM public.bodyshop_settlement_lines l
  JOIN public.bodyshop_settlements s ON s.id = l.settlement_id
  WHERE s.repair_card_id = 1627 AND l.party = 'insurance' AND NOT l.is_reversed;

  v_sync := public.sync_bodyshop_insurance_recon_for_card(1627, true, true);

  SELECT jsonb_object_agg(component, amount) INTO v_after
  FROM public.bodyshop_settlement_lines l
  JOIN public.bodyshop_settlements s ON s.id = l.settlement_id
  WHERE s.repair_card_id = 1627 AND l.party = 'insurance' AND NOT l.is_reversed;

  IF v_before IS DISTINCT FROM v_after THEN
    RAISE EXCEPTION 'DBL-0183 dry-run mutates ledger: before % after %', v_before, v_after;
  END IF;
  IF coalesce((v_sync->>'dry_run')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'DBL-0183 sync should be dry_run';
  END IF;
END $$;