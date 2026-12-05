-- Stage 3 safety: rejected correction rows must not be finalized (audit probe / Accounts reject).

CREATE OR REPLACE FUNCTION public.finalize_insurance_recon_correction(p_correction_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_row public.insurance_recon_corrections%ROWTYPE;
  v_match_key text;
  v_src public.insurance_recon_events%ROWTYPE;
  v_new_liability numeric;
  v_new_tds numeric;
  v_new_event_id bigint;
  v_revision_source text;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.insurance_recon_corrections WHERE id = p_correction_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'correction not found';
  END IF;

  IF v_row.verification_status = 'rejected' THEN
    RAISE EXCEPTION 'correction rejected' USING ERRCODE = '42501';
  END IF;

  IF v_row.verification_status = 'verified' THEN
    RETURN jsonb_build_object('status', 'already_verified', 'correction_id', p_correction_id);
  END IF;

  SELECT * INTO v_src FROM public.insurance_recon_events WHERE id = v_row.target_event_id;
  v_match_key := v_src.match_key;

  IF v_row.correction_kind = 'supersede_liability' THEN
    IF v_row.supersedes_event_id IS NOT NULL THEN
      UPDATE public.insurance_recon_events
      SET effective_status = 'superseded', record_version = record_version + 1
      WHERE id = v_row.supersedes_event_id AND effective_status = 'active';
    END IF;

    v_new_liability := COALESCE(
      (v_row.payload_after->>'liability_amount_inr')::numeric,
      (v_row.payload_after->>'do_amount_inr')::numeric
    );
    v_new_tds := (v_row.payload_after->>'tds_inr')::numeric;
    v_revision_source := 'correction:' || v_row.idempotency_key;

    INSERT INTO public.insurance_recon_events (
      source_event_id, event_type, insurer, claim_raw, claim_norm, match_key,
      liability_amount_inr, do_amount_inr, tds_inr, payment_component,
      evidence_type, effective_status, supersedes_event_id, payload
    )
    VALUES (
      v_revision_source,
      'insurance_do',
      v_src.insurer,
      v_src.claim_raw,
      v_src.claim_norm,
      v_src.match_key,
      v_new_liability,
      v_new_liability,
      v_new_tds,
      'LIABILITY',
      'Liability authorization',
      'active',
      v_row.supersedes_event_id,
      jsonb_build_object(
        'correction_id', p_correction_id,
        'revision_kind', 'supersede_liability',
        'payload_after', v_row.payload_after,
        'evidence_ref', v_row.evidence_ref
      )
    )
    ON CONFLICT (source_event_id) DO NOTHING
    RETURNING id INTO v_new_event_id;
  END IF;

  IF v_row.correction_kind = 'classification' AND v_row.payload_after ? 'payment_component' THEN
    UPDATE public.insurance_recon_events
    SET payment_component = v_row.payload_after->>'payment_component',
        record_version = record_version + 1
    WHERE id = v_row.target_event_id;
  END IF;

  IF v_row.correction_kind = 'exclude_from_post' THEN
    UPDATE public.insurance_recon_events
    SET excluded_from_post = COALESCE((v_row.payload_after->>'excluded_from_post')::boolean, true),
        record_version = record_version + 1
    WHERE id = v_row.target_event_id;
  END IF;

  IF v_row.correction_kind = 'financial_field' THEN
    UPDATE public.insurance_recon_events
    SET
      net_inr = COALESCE((v_row.payload_after->>'net_inr')::numeric, net_inr),
      gst_inr = COALESCE((v_row.payload_after->>'gst_inr')::numeric, gst_inr),
      tds_inr = COALESCE((v_row.payload_after->>'tds_inr')::numeric, tds_inr),
      gross_inr = COALESCE((v_row.payload_after->>'gross_inr')::numeric, gross_inr),
      do_amount_inr = COALESCE((v_row.payload_after->>'do_amount_inr')::numeric, do_amount_inr),
      liability_amount_inr = COALESCE((v_row.payload_after->>'liability_amount_inr')::numeric, liability_amount_inr),
      net_advised_inr = COALESCE((v_row.payload_after->>'net_advised_inr')::numeric, net_advised_inr),
      record_version = record_version + 1
    WHERE id = v_row.target_event_id;
  END IF;

  UPDATE public.insurance_recon_corrections
  SET verification_status = 'verified'
  WHERE id = p_correction_id;

  IF v_match_key IS NOT NULL THEN
    PERFORM public.refresh_insurance_recon_match(v_match_key);
  END IF;

  RETURN jsonb_build_object(
    'status', 'finalized',
    'correction_id', p_correction_id,
    'match_key', v_match_key,
    'revision_event_id', v_new_event_id
  );
END;
$$;