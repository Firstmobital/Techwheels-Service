-- TP20038298 full revised liability after supersede correction (local golden)
DO $$
DECLARE
  j jsonb;
  v_liab numeric;
  v_main numeric;
  v_tds numeric;
  v_status text;
  v_rec_version int;
  eid bigint;
BEGIN
  DELETE FROM public.insurance_recon_corrections WHERE idempotency_key LIKE 'golden-tp-rev-%'
     OR idempotency_key LIKE 'golden-supersede-%';
  DELETE FROM public.insurance_recon_events WHERE source_event_id LIKE 'correction:golden-tp-rev-%'
     OR source_event_id LIKE 'correction:golden-supersede-%';

  UPDATE public.insurance_recon_events
  SET effective_status = 'active', record_version = record_version + 1,
      liability_amount_inr = 46895.70, do_amount_inr = 46895.70, tds_inr = 1083.58
  WHERE source_event_id = 'golden:tp:do644';
  DELETE FROM public.insurance_recon_events
  WHERE match_key = 'Tata AIG|TP20038298'
    AND event_type = 'insurance_do'
    AND source_event_id <> 'golden:tp:do644';
  PERFORM public.refresh_insurance_recon_match('Tata AIG|TP20038298');

  SELECT id, record_version INTO eid, v_rec_version
  FROM public.insurance_recon_events WHERE source_event_id = 'golden:tp:do644';

  j := public.submit_insurance_recon_correction(jsonb_build_object(
    'idempotency_key', 'golden-tp-rev-full',
    'target_event_id', eid,
    'correction_kind', 'supersede_liability',
    'supersedes_event_id', eid,
    'reason', 'Revised liability per insurer mail 64111.50',
    'evidence_ref', 'golden-exception-765',
    'payload_after', jsonb_build_object(
      'liability_amount_inr', 64111.50,
      'tds_inr', 1083.58
    ),
    'accounts_approved', true,
    'approval_reference', 'golden-regression-local',
    'expected_record_version', v_rec_version,
    'dry_run', false
  ));

  IF j->>'status' IS DISTINCT FROM 'applied' THEN
    RAISE EXCEPTION 'FAIL TP supersede apply status %', j;
  END IF;

  SELECT effective_status, liability_amount_inr INTO v_status, v_liab
  FROM public.insurance_recon_events WHERE id = eid;
  IF v_status <> 'superseded' THEN
    RAISE EXCEPTION 'FAIL old DO not superseded got %', v_status;
  END IF;
  IF abs(v_liab - 46895.70) > 0.02 THEN
    RAISE EXCEPTION 'FAIL historical liability on superseded row expected 46895.70 got %', v_liab;
  END IF;

  v_liab := public.insurance_recon_effective_liability_inr('Tata AIG|TP20038298');
  IF abs(v_liab - 64111.50) > 0.02 THEN
    RAISE EXCEPTION 'FAIL TP effective liability expected 64111.50 got %', v_liab;
  END IF;

  v_main := public.sum_insurance_recon_effective_component('Tata AIG|TP20038298', 'MAIN');
  IF abs(v_main - 63027.92) > 0.02 THEN
    RAISE EXCEPTION 'FAIL TP remittance main got %', v_main;
  END IF;

  v_tds := public.insurance_recon_effective_tds_inr('Tata AIG|TP20038298');
  IF abs(v_tds - 1083.58) > 0.02 THEN
    RAISE EXCEPTION 'FAIL TP TDS expected 1083.58 got %', v_tds;
  END IF;

  IF (SELECT count(*) FROM public.insurance_recon_events
      WHERE match_key = 'Tata AIG|TP20038298' AND event_type = 'insurance_do' AND effective_status = 'active') <> 1 THEN
    RAISE EXCEPTION 'FAIL TP must have exactly one active DO liability row';
  END IF;

  RAISE NOTICE 'PASS TP20038298 revised liability full';
END $$;