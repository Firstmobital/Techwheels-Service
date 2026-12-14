DO $$
DECLARE
  v_rev text;
  v_fin integer;
  v_dry jsonb;
  v_main numeric;
  v_action text;
BEGIN
  v_rev := public.insurance_recon_auto_apply_revision();
  IF v_rev IS DISTINCT FROM '20261214-dbl-0219' THEN
    RAISE EXCEPTION 'expected auto_apply revision dbl-0219, got %', v_rev;
  END IF;

  v_fin := public.insurance_recon_distinct_financial_claim_identities_for_card(1384);
  IF v_fin IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'card 1384 financial idents expected 1, got %', v_fin;
  END IF;

  v_dry := public.sync_bodyshop_insurance_recon_for_card(1384, true, false);
  IF coalesce(v_dry->>'outcome', '') NOT IN ('eligible', 'processed', 'skipped') THEN
    RAISE EXCEPTION 'TP20043762 dry sync unexpected outcome %', v_dry->>'outcome';
  END IF;
  IF coalesce(v_dry->>'reason', '') = 'multiple_match_keys' THEN
    RAISE EXCEPTION 'TP20043762 still blocked by multiple_match_keys';
  END IF;

  IF coalesce(public.sum_insurance_recon_effective_component('Tata AIG|TP20043762', 'MAIN'), 0) < 45869 - 0.05 THEN
    RAISE EXCEPTION 'TP20043762 MAIN regression';
  END IF;

  RAISE NOTICE 'DBL-0219 checks passed (1384 financial_idents=% dry=%)',
    v_fin, v_dry->>'outcome';
END $$;