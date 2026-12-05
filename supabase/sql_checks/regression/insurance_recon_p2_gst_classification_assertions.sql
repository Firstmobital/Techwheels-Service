-- P2 functional regression (local dev; requires DBL-0140 + DBL-0141 + DBL-0142).
DO $$
DECLARE
  j jsonb;
  v_mot bigint;
BEGIN
  SELECT id INTO v_mot FROM public.insurance_recon_events WHERE source_event_id = 'golden:mot:gst511' LIMIT 1;
  IF v_mot IS NULL THEN
    RAISE NOTICE 'SKIP p2 — golden fixtures missing';
    RETURN;
  END IF;

  j := public.insurance_recon_p2_classify_event(v_mot);
  IF (j->>'inferred_component') IS DISTINCT FROM 'GST_ONLY' THEN
    RAISE EXCEPTION 'FAIL p2 ICICI gst511 expected GST_ONLY got %', j->>'inferred_component';
  END IF;

  j := public.insurance_recon_p2_classify_event(
    (SELECT id FROM public.insurance_recon_events WHERE source_event_id = 'golden:bajaj2269:nov-gst-820g' LIMIT 1)
  );
  IF (j->>'inferred_component') IS DISTINCT FROM 'GST_ONLY' THEN
    RAISE EXCEPTION 'FAIL p2 bajaj nov gst expected GST_ONLY got %', j->>'inferred_component';
  END IF;

  UPDATE public.insurance_recon_settings SET value = 'true' WHERE key = 'phase2_p2_classification_active';
  j := public.insurance_recon_p2_shadow_classify_batch(50);
  IF coalesce((j->>'classified')::int, 0) < 1 THEN
    UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'phase2_p2_classification_active';
    RAISE EXCEPTION 'FAIL p2 shadow batch classified 0';
  END IF;
  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'phase2_p2_classification_active';

  j := public.insurance_recon_outstanding_authoritative('ICICI Lombard|MOT18182634');
  IF j->>'advised_gst_inr' IS NULL THEN
    RAISE EXCEPTION 'FAIL p4 outstanding missing advised_gst_inr';
  END IF;

  RAISE NOTICE 'PASS p2_p4_functional_local';
END $$;