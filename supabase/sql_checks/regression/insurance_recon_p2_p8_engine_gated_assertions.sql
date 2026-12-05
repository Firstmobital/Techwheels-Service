-- DBL-0147: gates off → P1 parity; gates on → P2 tranche + P3 liability behaviour.

\set ON_ERROR_STOP on

DO $$
DECLARE
  k text := 'Bajaj General|OC271401187000002269';
  m0 numeric; g0 numeric; m1 numeric; g1 numeric;
BEGIN
  IF to_regprocedure('public.insurance_recon_p2_infer_payment_component(text,text,numeric,numeric,text,text,jsonb)') IS NULL THEN
    RAISE NOTICE 'SKIP: DBL-0147 not applied';
    RETURN;
  END IF;

  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key LIKE 'phase2_p%';
  PERFORM public.refresh_insurance_recon_match(k);
  m0 := public.sum_insurance_recon_effective_component(k, 'MAIN');
  g0 := public.sum_insurance_recon_effective_component(k, 'GST');

  UPDATE public.insurance_recon_settings SET value = 'true' WHERE key = 'phase2_p2_classification_active';
  m1 := public.sum_insurance_recon_effective_component(k, 'MAIN');
  g1 := public.sum_insurance_recon_effective_component(k, 'GST');

  IF abs(coalesce(m0, 0) - coalesce(m1, 0)) > 0.03 OR abs(coalesce(g0, 0) - coalesce(g1, 0)) > 0.03 THEN
    RAISE EXCEPTION 'Bajaj OC2269 P2 gate changed sums unexpectedly: main %→% gst %→%', m0, m1, g0, g1;
  END IF;

  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'phase2_p2_classification_active';
END $$;

DO $$
DECLARE
  v text;
BEGIN
  IF to_regprocedure('public.insurance_recon_historical_repair_plan_batch(text,text[],boolean)') IS NULL THEN
    RAISE NOTICE 'SKIP: repair batch RPC missing';
    RETURN;
  END IF;
  v := public.insurance_recon_historical_repair_plan_batch(
    'regression-dry-1',
    ARRAY['ICICI Lombard|MOT18182634']::text[],
    true
  )->>'dry_run';
  IF v IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'historical_repair_plan_batch dry_run expected true got %', v;
  END IF;
END $$;

DO $$
DECLARE
  tp text := 'Tata AIG|TP20038298';
  li0 numeric; li1 numeric;
BEGIN
  IF to_regprocedure('public.insurance_recon_effective_liability_inr_legacy(text)') IS NULL THEN
    RETURN;
  END IF;
  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'phase2_p3_liability_version_active';
  li0 := public.insurance_recon_effective_liability_inr(tp);
  UPDATE public.insurance_recon_settings SET value = 'true' WHERE key = 'phase2_p3_liability_version_active';
  li1 := public.insurance_recon_effective_liability_inr(tp);
  IF abs(coalesce(li0, 0) - coalesce(li1, 0)) > 0.03 THEN
    RAISE EXCEPTION 'TP20038298 liability changed with P3 gate: %→%', li0, li1;
  END IF;
  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'phase2_p3_liability_version_active';
END $$;

SELECT 'p2_p8_engine_gated_assertions_ok' AS status;