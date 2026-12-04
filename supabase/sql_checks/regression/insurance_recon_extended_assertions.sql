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

  SELECT id INTO eid FROM public.insurance_recon_events WHERE source_event_id = 'golden:tp:do644';
  j := public.submit_insurance_recon_correction(jsonb_build_object(
    'idempotency_key', 'golden-supersede-tp644',
    'target_event_id', eid,
    'correction_kind', 'supersede_liability',
    'supersedes_event_id', eid,
    'reason', 'golden revised liability 64111.50',
    'payload_after', jsonb_build_object('liability_amount_inr', 64111.50),
    'dry_run', false
  ));
  v_status := j->>'status';
  IF v_status IS DISTINCT FROM 'applied' THEN
    RAISE EXCEPTION 'FAIL supersede correction status %', v_status;
  END IF;
  SELECT effective_status INTO v_status FROM public.insurance_recon_events WHERE id = eid;
  IF v_status <> 'superseded' THEN
    RAISE EXCEPTION 'FAIL DO 644 effective_status got %', v_status;
  END IF;
  RAISE NOTICE 'PASS supersede_liability_correction';

  j := public.verify_insurance_recon_ingest_readback(
    (SELECT id FROM public.insurance_recon_events WHERE source_event_id = 'golden:ta:pay116')
  );
  IF COALESCE((j->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL readback golden:ta:pay116';
  END IF;
  RAISE NOTICE 'PASS verify_readback';
END $$;