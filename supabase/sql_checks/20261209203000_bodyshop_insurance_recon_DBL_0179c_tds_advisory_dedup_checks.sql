-- DBL-0179c: extracted TDS must not stack on postable payment_advisory TDS (controlled batch regressions).

DO $$
DECLARE
  v_tds numeric;
BEGIN
  v_tds := public.sum_insurance_recon_effective_component('Shriram General|100003127N0150247', 'TDS');
  IF abs(v_tds - 1579) > 0.02 THEN
    RAISE EXCEPTION 'Shriram 1392 expected TDS 1579 got %', v_tds;
  END IF;

  v_tds := public.sum_insurance_recon_effective_component('SBI General|MVO4386641', 'TDS');
  IF abs(v_tds - 268) > 0.02 THEN
    RAISE EXCEPTION 'SBI 1580 expected TDS 268 got %', v_tds;
  END IF;

  v_tds := public.sum_insurance_recon_effective_component('Tata AIG|TP20045199', 'TDS');
  IF abs(v_tds - 137.4) > 0.02 THEN
    RAISE EXCEPTION 'Tata 1685 expected TDS 137.40 got %', v_tds;
  END IF;

  -- Excluded advisory + extract-only path must remain (ICICI 1335 / 1589).
  v_tds := public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18337158', 'TDS');
  IF abs(v_tds - 1189) > 0.02 THEN
    RAISE EXCEPTION 'ICICI 1335 expected TDS 1189 (extract-only) got %', v_tds;
  END IF;

  v_tds := public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18411418', 'TDS');
  IF abs(v_tds - 610) > 0.02 THEN
    RAISE EXCEPTION 'ICICI 1589 expected TDS 610 (extract-only) got %', v_tds;
  END IF;
END $$;