DO $$
DECLARE
  v_tds numeric;
  v_gst numeric;
  v_main numeric;
  v_do_gst numeric;
  v_pay_gst numeric;
BEGIN
  v_tds := public.insurance_recon_effective_tds_inr('Tata AIG|3001672209');
  IF abs(v_tds - 336.97) > 0.02 THEN
    RAISE EXCEPTION 'FAIL 3001672209 effective TDS expected 336.97 got %', v_tds;
  END IF;

  v_main := public.sum_insurance_recon_effective_component('Tata AIG|3001672209', 'MAIN');
  v_gst := public.sum_insurance_recon_effective_component('Tata AIG|3001672209', 'GST');
  IF abs(v_main - 19724.07) > 0.02 OR abs(v_gst - 3060.18) > 0.02 THEN
    RAISE EXCEPTION 'FAIL 3001672209 main/gst % %', v_main, v_gst;
  END IF;

  SELECT gst_inr INTO v_do_gst FROM public.insurance_recon_events WHERE source_event_id = 'golden:ta:do60';
  SELECT gst_inr INTO v_pay_gst FROM public.insurance_recon_events WHERE source_event_id = 'golden:ta:pay116';
  IF v_do_gst IS NULL OR v_pay_gst IS NULL THEN
    RAISE EXCEPTION 'FAIL missing golden TA rows';
  END IF;
  IF abs(v_gst - v_pay_gst) > 0.02 THEN
    RAISE EXCEPTION 'FAIL effective GST must follow payment advisory not DO GST';
  END IF;
  IF abs(v_do_gst - 2191.20) > 0.02 THEN
    RAISE EXCEPTION 'FAIL DO GST preserved as historical %', v_do_gst;
  END IF;

  -- NULL vs zero: uninformed field stays null on payment row
  IF (SELECT tds_inr FROM public.insurance_recon_events WHERE source_event_id = 'golden:ta:pay116') IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL payment tds should remain null not zero placeholder';
  END IF;

  RAISE NOTICE 'PASS 3001672209 TDS and GST semantics';
END $$;