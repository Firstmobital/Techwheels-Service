-- BODYSHOP-INS-RECON-001 P2 (local dev only): record evidence-backed GST/Main tranche classification.
-- Does not alter production effective sums until explicit P2 activation.
-- Bajaj OC2269 pattern: MAIN + source GST on Oct UTR; GST_ONLY release on separate Nov UTR.

CREATE OR REPLACE FUNCTION public.insurance_recon_record_payment_classification(
  p_event_id bigint,
  p_rule_id text,
  p_inferred_component text,
  p_confidence text DEFAULT 'review',
  p_evidence jsonb DEFAULT '{}'::jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_match_key text;
  v_id bigint;
BEGIN
  SELECT match_key INTO v_match_key FROM public.insurance_recon_events WHERE id = p_event_id;
  IF v_match_key IS NULL THEN
    RAISE EXCEPTION 'event not found' USING ERRCODE = '23503';
  END IF;
  INSERT INTO public.insurance_recon_payment_component_classifications (
    event_id, match_key, inferred_component, confidence, rule_id, evidence_json
  ) VALUES (
    p_event_id, v_match_key, p_inferred_component, coalesce(nullif(btrim(p_confidence), ''), 'review'),
    p_rule_id, coalesce(p_evidence, '{}'::jsonb)
  )
  ON CONFLICT (event_id, rule_id) DO UPDATE SET
    inferred_component = EXCLUDED.inferred_component,
    confidence = EXCLUDED.confidence,
    evidence_json = EXCLUDED.evidence_json
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_record_payment_classification IS
  'P2 dev: audit classification without mutating source financial columns on insurance_recon_events.';