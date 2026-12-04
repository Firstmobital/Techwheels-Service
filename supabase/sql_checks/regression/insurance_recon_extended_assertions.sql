-- Extended regression: lookup, exceptions, supersede correction, read-back
DO $$
DECLARE
  j jsonb;
  v_status text;
  eid bigint;
BEGIN
  j := public.lookup_insurance_recon_source_event('golden:mot:gst511');
  IF COALESCE((j->>'found')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL lookup golden:mot:gst511';
  END IF;
  RAISE NOTICE 'PASS lookup_source_event';

  IF (SELECT count(*) FROM public.list_insurance_recon_unresolved_exceptions('Tata AIG|TP20038298')) < 1 THEN
    RAISE EXCEPTION 'FAIL expected exception row TP20038298';
  END IF;
  RAISE NOTICE 'PASS list_unresolved_exceptions';

  j := public.verify_insurance_recon_ingest_readback(
    (SELECT id FROM public.insurance_recon_events WHERE source_event_id = 'golden:ta:pay116')
  );
  IF COALESCE((j->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL readback golden:ta:pay116';
  END IF;
  RAISE NOTICE 'PASS verify_readback';
END $$;