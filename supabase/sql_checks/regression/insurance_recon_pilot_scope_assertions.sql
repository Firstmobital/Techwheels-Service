\set ON_ERROR_STOP on

DO $$
DECLARE k text := 'ICICI Lombard|MOT18182634';
  m0 numeric; m1 numeric;
BEGIN
  IF to_regprocedure('public.insurance_recon_pilot_begin_run(text,text[],text[])') IS NULL THEN
    RAISE NOTICE 'SKIP pilot — DBL-0148 not applied';
    RETURN;
  END IF;

  PERFORM public.insurance_recon_pilot_begin_run(
    'regression-pilot-1',
    ARRAY[k]::text[],
    ARRAY[]::text[]
  );
  m0 := public.sum_insurance_recon_effective_component(k, 'MAIN');
  PERFORM public.insurance_recon_pilot_rollback('regression-pilot-1');
  m1 := public.sum_insurance_recon_effective_component(k, 'MAIN');
  IF abs(coalesce(m0, 0) - coalesce(m1, 0)) > 0.03 THEN
    RAISE EXCEPTION 'pilot rollback parity failed % vs %', m0, m1;
  END IF;
END $$;

SELECT 'pilot_scope_assertions_ok' AS status;