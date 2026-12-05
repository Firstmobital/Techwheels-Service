-- Stage 3 live-apply gates: no dry_run idempotency promotion, accounts approval, record_version, evidence.

CREATE OR REPLACE FUNCTION public.apply_insurance_recon_correction(p jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_id bigint;
  v_key text;
  v_dry boolean := true;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'insurance_recon correction forbidden' USING ERRCODE = '42501';
  END IF;

  v_key := nullif(btrim(p->>'idempotency_key'), '');
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key required';
  END IF;

  v_dry := COALESCE((p->>'dry_run')::boolean, true);

  INSERT INTO public.insurance_recon_corrections (
    target_event_id,
    correction_kind,
    supersedes_event_id,
    payload_before,
    payload_after,
    reason,
    evidence_ref,
    idempotency_key,
    verification_json
  )
  VALUES (
    (p->>'target_event_id')::bigint,
    p->>'correction_kind',
    nullif(p->>'supersedes_event_id', '')::bigint,
    COALESCE(p->'payload_before', '{}'::jsonb),
    COALESCE(p->'payload_after', '{}'::jsonb),
    COALESCE(p->>'reason', ''),
    p->>'evidence_ref',
    v_key,
    jsonb_build_object(
      'submitted_dry_run', v_dry,
      'expected_record_version', p->'expected_record_version',
      'approval_reference', p->'approval_reference',
      'promote_from_correction_id', p->'promote_from_correction_id'
    )
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.insurance_recon_corrections WHERE idempotency_key = v_key;
  END IF;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_insurance_recon_correction(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_id bigint;
  v_key text;
  v_dry boolean := true;
  v_existing public.insurance_recon_corrections%ROWTYPE;
  v_evt public.insurance_recon_events%ROWTYPE;
  v_match_key text;
  v_promote bigint;
  v_payload jsonb := p;
  v_status text;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'insurance_recon correction forbidden' USING ERRCODE = '42501';
  END IF;

  v_dry := COALESCE((p->>'dry_run')::boolean, true);
  v_key := nullif(btrim(p->>'idempotency_key'), '');

  IF v_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key required';
  END IF;
  IF nullif(btrim(p->>'reason'), '') IS NULL THEN
    RAISE EXCEPTION 'reason required';
  END IF;
  IF nullif(btrim(p->>'evidence_ref'), '') IS NULL THEN
    RAISE EXCEPTION 'evidence_ref required (Gmail message id, source_event_id, or audit ref)';
  END IF;

  SELECT * INTO v_evt FROM public.insurance_recon_events WHERE id = (p->>'target_event_id')::bigint;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'target_event_id not found';
  END IF;

  IF v_payload->'payload_before' IS NULL OR v_payload->'payload_before' = '{}'::jsonb THEN
    v_payload := v_payload || jsonb_build_object(
      'payload_before',
      jsonb_build_object(
        'payment_component', v_evt.payment_component,
        'net_inr', v_evt.net_inr,
        'gst_inr', v_evt.gst_inr,
        'tds_inr', v_evt.tds_inr,
        'record_version', v_evt.record_version,
        'effective_status', v_evt.effective_status
      )
    );
  END IF;

  SELECT * INTO v_existing FROM public.insurance_recon_corrections WHERE idempotency_key = v_key;

  IF NOT v_dry THEN
    IF COALESCE((p->>'accounts_approved')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'accounts_approved=true required for live correction' USING ERRCODE = '42501';
    END IF;
    IF nullif(btrim(p->>'approval_reference'), '') IS NULL THEN
      RAISE EXCEPTION 'approval_reference required for live correction' USING ERRCODE = '42501';
    END IF;
    IF (p->>'expected_record_version') IS NULL
      OR (p->>'expected_record_version')::int IS DISTINCT FROM v_evt.record_version THEN
      RAISE EXCEPTION 'stale record_version: expected % got %', p->>'expected_record_version', v_evt.record_version
        USING ERRCODE = '40001';
    END IF;

    IF FOUND AND COALESCE((v_existing.verification_json->>'submitted_dry_run')::boolean, false) THEN
      RAISE EXCEPTION
        'dry_run idempotency_key cannot be promoted; use a new apply idempotency_key and promote_from_correction_id'
        USING ERRCODE = '42501';
    END IF;

    v_promote := nullif(p->>'promote_from_correction_id', '')::bigint;
    IF v_promote IS NOT NULL THEN
      SELECT * INTO v_existing FROM public.insurance_recon_corrections WHERE id = v_promote;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'promote_from_correction_id not found';
      END IF;
      IF v_existing.verification_status = 'rejected' THEN
        RAISE EXCEPTION 'cannot promote rejected correction';
      END IF;
      IF v_existing.target_event_id <> v_evt.id THEN
        RAISE EXCEPTION 'promote_from_correction_id target mismatch';
      END IF;
    END IF;
  END IF;

  v_payload := v_payload || jsonb_build_object('dry_run', v_dry);
  v_id := public.apply_insurance_recon_correction(v_payload);

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('status', 'duplicate', 'dry_run', v_dry);
  END IF;

  SELECT verification_status INTO v_status
  FROM public.insurance_recon_corrections WHERE id = v_id;

  IF v_status = 'verified' THEN
    SELECT match_key INTO v_match_key FROM public.insurance_recon_events WHERE id = v_evt.id;
    RETURN jsonb_build_object(
      'status', 'already_verified',
      'correction_id', v_id,
      'match_key', v_match_key
    );
  END IF;

  IF NOT v_dry THEN
    PERFORM public.finalize_insurance_recon_correction(v_id);
  END IF;

  v_match_key := v_evt.match_key;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_dry THEN 'dry_run' ELSE 'applied' END,
    'correction_id', v_id,
    'match_key', v_match_key,
    'readback', CASE WHEN v_match_key IS NOT NULL THEN public.get_insurance_recon_claim_state(v_match_key) ELSE NULL END
  );
END;
$$;