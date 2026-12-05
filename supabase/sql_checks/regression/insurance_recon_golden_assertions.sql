-- Executable regression assertions (raises on failure).
DO $$
DECLARE
  v_main numeric;
  v_gst numeric;
  v_liab numeric;
  v_sugg_main numeric;
  v_sugg_gst numeric;
BEGIN
  -- MOT18182634: GST 2089.24, MAIN 0 (matcher v2 + P1 effective sums)
  v_main := public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18182634', 'MAIN');
  v_gst := public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18182634', 'GST');
  IF abs(v_main - 0) > 0.02 THEN
    RAISE EXCEPTION 'FAIL MOT18182634 effective MAIN expected 0 got %', v_main;
  END IF;
  IF abs(v_gst - 2089.24) > 0.02 THEN
    RAISE EXCEPTION 'FAIL MOT18182634 effective GST expected 2089.24 got %', v_gst;
  END IF;
  SELECT suggested_main, suggested_gst INTO v_sugg_main, v_sugg_gst
  FROM public.insurance_recon_claim_status WHERE match_key = 'ICICI Lombard|MOT18182634';
  IF abs(COALESCE(v_sugg_main,0) - 0) > 0.02 OR abs(COALESCE(v_sugg_gst,0) - 2089.24) > 0.02 THEN
    RAISE EXCEPTION 'FAIL MOT18182634 suggested got main=% gst=%', v_sugg_main, v_sugg_gst;
  END IF;
  RAISE NOTICE 'PASS MOT18182634';

  -- TP20038298 remittance
  v_main := public.sum_insurance_recon_effective_component('Tata AIG|TP20038298', 'MAIN');
  IF abs(v_main - 63027.92) > 0.02 THEN
    RAISE EXCEPTION 'FAIL TP20038298 effective MAIN expected 63027.92 got %', v_main;
  END IF;
  v_liab := public.insurance_recon_effective_liability_inr('Tata AIG|TP20038298');
  IF abs(v_liab - 46895.70) > 0.02 THEN
    RAISE EXCEPTION 'FAIL TP20038298 liability still original DO (expected 46895.70 until supersede correction) got %', v_liab;
  END IF;
  RAISE NOTICE 'PASS TP20038298';

  -- 3001672209 payment mapping
  v_main := public.sum_insurance_recon_effective_component('Tata AIG|3001672209', 'MAIN');
  v_gst := public.sum_insurance_recon_effective_component('Tata AIG|3001672209', 'GST');
  IF abs(v_main - 19724.07) > 0.02 OR abs(v_gst - 3060.18) > 0.02 THEN
    RAISE EXCEPTION 'FAIL 3001672209 main/gst got % / %', v_main, v_gst;
  END IF;
  v_liab := public.insurance_recon_effective_liability_inr('Tata AIG|3001672209');
  IF abs(v_liab - 20061.03) > 0.02 THEN
    RAISE EXCEPTION 'FAIL 3001672209 liability got %', v_liab;
  END IF;
  RAISE NOTICE 'PASS 3001672209';
END $$;

-- Duplicate ingest
DO $$
DECLARE
  j jsonb;
BEGIN
  j := public.ingest_insurance_recon_event('{"source_event_id":"golden:mot:gst511","event_type":"payment_advisory","insurer":"ICICI Lombard","claim_raw":"MOT18182634","evidence_type":"Insurer advice","net_inr":1}'::jsonb);
  IF j->>'status' <> 'duplicate' THEN
    RAISE EXCEPTION 'FAIL duplicate ingest expected duplicate got %', j;
  END IF;
  RAISE NOTICE 'PASS duplicate_source_event_id';
END $$;