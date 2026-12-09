-- DBL-0179d regression: separate tranches vs corroboration (non-w3c source_event_id prefix).

DO $$
DECLARE
  v_key text := 'Test Insurer|DBL0179DTRANCHEREG';
  v_eff numeric;
  v_ext numeric;
  v_id_mb1 bigint;
  v_id_mb2 bigint;
  v_id_a1 bigint;
  v_id_a2 bigint;
BEGIN
  DELETE FROM public.insurance_recon_events WHERE match_key = v_key;

  INSERT INTO public.insurance_recon_events (
    source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, effective_status, excluded_from_post,
    tds_inr, utr, payment_date, payload
  ) VALUES (
    'dbl0179d-tranche-regression:a1:payment_advisory-1', 'chatgpt_dot', 1, 'payment_advisory', now(),
    'Test Insurer', 'TRANCHE1', 'TRANCHE1', v_key, 'active', false,
    500, 'UTR-TRANCHE-A', '2026-06-01'::date, '{}'::jsonb
  ) RETURNING id INTO v_id_a1;

  INSERT INTO public.insurance_recon_events (
    source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, effective_status, excluded_from_post,
    tds_inr, utr, payment_date, payload
  ) VALUES (
    'dbl0179d-tranche-regression:a2:payment_advisory-2', 'chatgpt_dot', 1, 'payment_advisory', now(),
    'Test Insurer', 'TRANCHE2', 'TRANCHE2', v_key, 'active', false,
    500, 'UTR-TRANCHE-B', '2026-06-15'::date, '{}'::jsonb
  ) RETURNING id INTO v_id_a2;

  INSERT INTO public.insurance_recon_events (
    source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, effective_status, excluded_from_post,
    payload
  ) VALUES (
    'dbl0179d-tranche-regression:m1:mailbox_evidence', 'chatgpt_dot', 1, 'mailbox_evidence', now(),
    'Test Insurer', 'TRANCHE1', 'TRANCHE1', v_key, 'active', true,
    jsonb_build_object('extracted_payment', jsonb_build_object(
      'tds_inr', 500, 'utr', 'UTR-TRANCHE-A', 'payment_date', '2026-06-01'
    ))
  ) RETURNING id INTO v_id_mb1;

  INSERT INTO public.insurance_recon_events (
    source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, effective_status, excluded_from_post,
    payload
  ) VALUES (
    'dbl0179d-tranche-regression:m2:mailbox_evidence', 'chatgpt_dot', 1, 'mailbox_evidence', now(),
    'Test Insurer', 'TRANCHE2', 'TRANCHE2', v_key, 'active', true,
    jsonb_build_object('extracted_payment', jsonb_build_object(
      'tds_inr', 500, 'payment_date', '2026-06-15'
    ))
  ) RETURNING id INTO v_id_mb2;

  v_eff := public.sum_insurance_recon_effective_component(v_key, 'TDS');
  v_ext := public.sum_insurance_recon_engine_extracted_component(v_key, 'TDS');

  IF abs(v_eff - 1000) > 0.02 THEN
    RAISE EXCEPTION 'two-tranche want eff TDS 1000 got % (extract contrib %)', v_eff, v_ext;
  END IF;

  IF NOT public.insurance_recon_mailbox_extract_corroborates_advisory(v_id_mb1, v_id_a1) THEN
    RAISE EXCEPTION 'mb1 should corroborate a1';
  END IF;

  IF NOT public.insurance_recon_mailbox_extract_corroborates_advisory(v_id_mb2, v_id_a2) THEN
    RAISE EXCEPTION 'mb2 should corroborate a2 by payment_date';
  END IF;

  DELETE FROM public.insurance_recon_events WHERE match_key = v_key;
END $$;

-- Single postable advisory + mailbox TDS re-ingest (no UTR / date on extract): dedupe, not double-count.
DO $$
DECLARE
  v_key text := 'Test Insurer|DBL0179DSINGLEADV';
  v_eff numeric;
  v_ext numeric;
  v_id_mb bigint;
  v_id_a bigint;
BEGIN
  DELETE FROM public.insurance_recon_events WHERE match_key = v_key;

  INSERT INTO public.insurance_recon_events (
    source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, effective_status, excluded_from_post,
    tds_inr, payment_date, payload
  ) VALUES (
    'dbl0179d-single-advisory:a1:payment_advisory', 'chatgpt_dot', 1, 'payment_advisory', now(),
    'Test Insurer', 'SINGLE', 'SINGLE', v_key, 'active', false,
    750, '2026-07-01'::date, '{}'::jsonb
  ) RETURNING id INTO v_id_a;

  INSERT INTO public.insurance_recon_events (
    source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, effective_status, excluded_from_post,
    payload
  ) VALUES (
    'dbl0179d-single-advisory:m1:mailbox_evidence', 'chatgpt_dot', 1, 'mailbox_evidence', now(),
    'Test Insurer', 'SINGLE', 'SINGLE', v_key, 'active', true,
    jsonb_build_object('extracted_payment', jsonb_build_object('tds_inr', 750))
  ) RETURNING id INTO v_id_mb;

  v_eff := public.sum_insurance_recon_effective_component(v_key, 'TDS');
  v_ext := public.sum_insurance_recon_engine_extracted_component(v_key, 'TDS');

  IF abs(v_eff - 750) > 0.02 THEN
    RAISE EXCEPTION 'single-advisory want eff TDS 750 got % (extract contrib %)', v_eff, v_ext;
  END IF;

  IF NOT public.insurance_recon_mailbox_extract_corroborates_advisory(v_id_mb, v_id_a) THEN
    RAISE EXCEPTION 'single-advisory mailbox should corroborate via lone-advice tranche rule';
  END IF;

  DELETE FROM public.insurance_recon_events WHERE match_key = v_key;
END $$;