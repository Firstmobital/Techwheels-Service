-- Post DBL-0179c ledger reversal verification + re-ingest safety + 0179d regression.

DO $$
DECLARE
  v_posted numeric;
  v_tgt numeric;
  v_tds numeric;
  v_dup integer;
BEGIN
  -- Posted = target on corrected cards
  SELECT public._bodyshop_insurance_recon_posted_component(1392, 'TDS'),
         (SELECT a.tds_inr FROM public.bodyshop_recon_advised_components('Shriram General|100003127N0150247') a LIMIT 1)
    INTO v_posted, v_tgt;
  IF abs(v_posted - 1579) > 0.02 OR abs(v_tgt - 1579) > 0.02 THEN
    RAISE EXCEPTION '1392 TDS posted=% tgt=%', v_posted, v_tgt;
  END IF;

  SELECT public._bodyshop_insurance_recon_posted_component(1580, 'TDS'),
         (SELECT a.tds_inr FROM public.bodyshop_recon_advised_components('SBI General|MVO4386641') a LIMIT 1)
    INTO v_posted, v_tgt;
  IF abs(v_posted - 268) > 0.02 OR abs(v_tgt - 268) > 0.02 THEN
    RAISE EXCEPTION '1580 TDS posted=% tgt=%', v_posted, v_tgt;
  END IF;

  SELECT public._bodyshop_insurance_recon_posted_component(1685, 'TDS'),
         (SELECT a.tds_inr FROM public.bodyshop_recon_advised_components('Tata AIG|TP20045199') a LIMIT 1)
    INTO v_posted, v_tgt;
  IF abs(v_posted - 137.4) > 0.02 OR abs(v_tgt - 137.4) > 0.02 THEN
    RAISE EXCEPTION '1685 TDS posted=% tgt=%', v_posted, v_tgt;
  END IF;

  -- Original lines reversed; reversal audit rows exist
  IF NOT EXISTS (
    SELECT 1 FROM public.bodyshop_settlement_lines
    WHERE reverses_line_id IN (3874, 3869, 3873) AND line_type = 'reversal'
  ) THEN
    RAISE EXCEPTION 'missing reversal rows for 3874/3869/3873';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bodyshop_settlement_lines
    WHERE id IN (3874, 3869, 3873) AND NOT is_reversed
  ) THEN
    RAISE EXCEPTION 'original lines should be is_reversed';
  END IF;

  -- MAIN preserved
  IF public._bodyshop_insurance_recon_posted_component(1392, 'MAIN') < 91586 THEN
    RAISE EXCEPTION '1392 MAIN missing';
  END IF;
  IF public._bodyshop_insurance_recon_posted_component(1685, 'MAIN') < 7037 THEN
    RAISE EXCEPTION '1685 MAIN missing';
  END IF;

  -- Dry-run must not flag structural TDS excess
  IF (public.sync_bodyshop_insurance_recon_for_card(1392, true, false)->>'outcome') = 'flagged'
     AND (public.sync_bodyshop_insurance_recon_for_card(1392, true, false)->>'reason') = 'structural_component_excess' THEN
    RAISE EXCEPTION '1392 still structural_component_excess';
  END IF;
END $$;

-- 0179d: two postable advisories same TDS amount, different UTR → effective sums both (typed layer)
SELECT public.sum_insurance_recon_effective_component('Bajaj General|OC271401187000002269', 'MAIN') AS bajaj_main_sample;