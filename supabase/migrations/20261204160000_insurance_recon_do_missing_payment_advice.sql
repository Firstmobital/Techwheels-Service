-- DBL-0118 — DO missing: tracker DO blank + mail payment advice (not only insurance_do events).
-- Requires DBL-0113 (exception_codes, refresh_insurance_recon_match v2).

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_card_id integer;
  v_insurer text;
  v_claim_norm text;
  v_vehicle text;
  v_advised_main numeric(14,2);
  v_advised_gst numeric(14,2);
  v_advised_tds numeric(14,2);
  v_posted_main numeric(14,2);
  v_posted_gst numeric(14,2);
  v_posted_tds numeric(14,2);
  v_batch_amt numeric(14,2);
  v_action text := 'OK';
  v_confidence smallint;
  v_utr text;
  v_msgs jsonb := '[]'::jsonb;
  v_exceptions text[] := '{}'::text[];
  v_mail_do numeric(14,2);
  v_internal_do numeric(14,2);
  v_ref_missing boolean := false;
BEGIN
  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN
    RETURN;
  END IF;

  SELECT e.insurer, e.claim_norm, e.vehicle
  INTO v_insurer, v_claim_norm, v_vehicle
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key
  ORDER BY e.ingested_at DESC
  LIMIT 1;

  v_card_id := public.resolve_bodyshop_card_for_recon(v_insurer, v_claim_norm, v_vehicle, NULL);

  SELECT
    COALESCE(sum(net_inr), 0),
    COALESCE(sum(gst_inr), 0),
    COALESCE(sum(tds_inr), 0)
  INTO v_advised_main, v_advised_gst, v_advised_tds
  FROM public.insurance_recon_events
  WHERE match_key = v_key
    AND excluded_from_post = false
    AND event_type = 'payment_advisory';

  v_posted_main := 0;
  v_posted_gst := 0;
  v_posted_tds := 0;
  IF v_card_id IS NOT NULL THEN
    SELECT
      COALESCE(sum(CASE WHEN component = 'MAIN' THEN amount ELSE 0 END), 0),
      COALESCE(sum(CASE WHEN component = 'GST' THEN amount ELSE 0 END), 0),
      COALESCE(sum(CASE WHEN component = 'TDS' THEN amount ELSE 0 END), 0)
    INTO v_posted_main, v_posted_gst, v_posted_tds
    FROM public.bodyshop_settlement_lines
    WHERE repair_card_id = v_card_id
      AND party = 'insurance'
      AND is_reversed = false
      AND line_type = 'do_component';
  END IF;

  v_confidence := CASE
    WHEN v_card_id IS NULL THEN 0
    WHEN v_claim_norm IS NOT NULL AND v_vehicle IS NOT NULL THEN 100
    WHEN v_claim_norm IS NOT NULL THEN 90
    ELSE 70
  END;

  v_mail_do := public._insurance_recon_effective_mail_do(v_key);
  IF v_card_id IS NOT NULL THEN
    v_internal_do := public._insurance_recon_internal_do_amount(v_card_id);
  END IF;

  IF v_card_id IS NULL THEN
    v_exceptions := array_append(v_exceptions, 'NO_CARD');
    v_msgs := jsonb_build_array(jsonb_build_object('code', 'NO_CARD', 'text', 'No repair card for match_key'));
  ELSE
    IF (v_internal_do IS NULL OR v_internal_do <= 0) THEN
      IF v_mail_do IS NOT NULL AND v_mail_do > 0 THEN
        v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      ELSIF v_advised_main > 0.01 THEN
        v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
        v_msgs := v_msgs || jsonb_build_array(
          jsonb_build_object(
            'code',
            'DO_CAPTURE_MISSING',
            'text',
            'Payment advice ingested; tracker DO is blank or zero. Capture mail DO amount or enter DO on Billing.'
          )
        );
      END IF;
    END IF;

    IF v_mail_do IS NOT NULL AND v_mail_do > 0
      AND v_internal_do IS NOT NULL AND v_internal_do > 0
      AND abs(v_internal_do - v_mail_do) > 0.50
    THEN
      v_exceptions := array_append(v_exceptions, 'DO_AMOUNT_MISMATCH');
    END IF;

    IF v_advised_main > 0.01 AND v_posted_main < 0.01 THEN
      v_exceptions := array_append(v_exceptions, 'POST_MISSING');
    ELSIF v_advised_main > 0.01 AND abs(v_posted_main - v_advised_main) > 0.01 THEN
      SELECT max(net_inr) INTO v_batch_amt
      FROM public.insurance_recon_events e
      WHERE e.excluded_from_post = true
        AND e.evidence_type ILIKE 'batch control'
        AND e.utr IS NOT NULL
        AND e.utr IN (
          SELECT DISTINCT utr FROM public.insurance_recon_events WHERE match_key = v_key AND utr IS NOT NULL
        );
      IF v_batch_amt IS NOT NULL AND abs(v_posted_main - v_batch_amt) < 0.01 THEN
        v_exceptions := array_append(v_exceptions, 'BATCH_LEAK');
      ELSE
        v_exceptions := array_append(v_exceptions, 'AMOUNT_MISMATCH');
      END IF;
    ELSIF v_advised_main > 0.01
      AND abs(v_posted_main - v_advised_main) <= 0.01
      AND (abs(v_posted_gst - v_advised_gst) > 0.01 OR abs(v_posted_tds - v_advised_tds) > 0.01)
    THEN
      v_exceptions := array_append(v_exceptions, 'AMOUNT_MISMATCH');
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.bodyshop_settlement_lines l
      WHERE l.repair_card_id = v_card_id
        AND l.party = 'insurance'
        AND l.is_reversed = false
        AND l.line_type = 'do_component'
        AND COALESCE(l.amount, 0) > 0.005
        AND nullif(btrim(COALESCE(l.reference, '')), '') IS NULL
    ) INTO v_ref_missing;

    IF v_ref_missing AND v_advised_main > 0.01 AND v_posted_main > 0.01 THEN
      v_exceptions := array_append(v_exceptions, 'REF_MISSING');
    END IF;
  END IF;

  IF array_length(v_exceptions, 1) IS NULL THEN
    v_action := 'OK';
  ELSE
    v_action := v_exceptions[1];
    IF 'NO_CARD' = ANY (v_exceptions) THEN
      v_action := 'NO_CARD';
    ELSIF 'DO_CAPTURE_MISSING' = ANY (v_exceptions) THEN
      v_action := 'DO_CAPTURE_MISSING';
    ELSIF 'DO_AMOUNT_MISMATCH' = ANY (v_exceptions) THEN
      v_action := 'DO_AMOUNT_MISMATCH';
    ELSIF 'POST_MISSING' = ANY (v_exceptions) THEN
      v_action := 'POST_MISSING';
    ELSIF 'REF_MISSING' = ANY (v_exceptions) THEN
      v_action := 'REF_MISSING';
    ELSIF 'AMOUNT_MISMATCH' = ANY (v_exceptions) THEN
      v_action := 'AMOUNT_MISMATCH';
    ELSIF 'BATCH_LEAK' = ANY (v_exceptions) THEN
      v_action := 'BATCH_LEAK';
    END IF;
  END IF;

  SELECT e.utr INTO v_utr
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key AND e.utr IS NOT NULL AND e.excluded_from_post = false
  ORDER BY e.ingested_at DESC
  LIMIT 1;

  INSERT INTO public.insurance_recon_claim_status (
    match_key, repair_card_id, match_confidence, last_event_at, action_code,
    suggested_main, suggested_gst, suggested_tds, suggested_reference, messages, updated_at,
    exception_codes, mail_do_inr, internal_do_inr
  ) VALUES (
    v_key, v_card_id, v_confidence, now(), v_action,
    NULLIF(v_advised_main, 0), NULLIF(v_advised_gst, 0), NULLIF(v_advised_tds, 0),
    v_utr, v_msgs, now(),
    COALESCE(v_exceptions, '{}'::text[]), v_mail_do, v_internal_do
  )
  ON CONFLICT (match_key) DO UPDATE SET
    repair_card_id = EXCLUDED.repair_card_id,
    match_confidence = EXCLUDED.match_confidence,
    last_event_at = GREATEST(insurance_recon_claim_status.last_event_at, EXCLUDED.last_event_at),
    action_code = EXCLUDED.action_code,
    suggested_main = EXCLUDED.suggested_main,
    suggested_gst = EXCLUDED.suggested_gst,
    suggested_tds = EXCLUDED.suggested_tds,
    suggested_reference = EXCLUDED.suggested_reference,
    messages = EXCLUDED.messages,
    updated_at = now(),
    exception_codes = EXCLUDED.exception_codes,
    mail_do_inr = EXCLUDED.mail_do_inr,
    internal_do_inr = EXCLUDED.internal_do_inr;
END;
$$;