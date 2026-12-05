DO $$
DECLARE v_vol char;
BEGIN
  SELECT provolatile INTO v_vol
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'insurance_recon_shadow_classify_event';
  IF v_vol IS DISTINCT FROM 's' THEN
    RAISE EXCEPTION 'FAIL s2 shadow not STABLE got %', v_vol;
  END IF;
  IF strpos(pg_get_functiondef('public.insurance_recon_shadow_classify_event(bigint)'::regprocedure), 'refresh_insurance_recon_match') > 0 THEN
    RAISE EXCEPTION 'FAIL s2 shadow must not call refresh';
  END IF;
  RAISE NOTICE 'PASS s2_shadow_stable';
END $$;