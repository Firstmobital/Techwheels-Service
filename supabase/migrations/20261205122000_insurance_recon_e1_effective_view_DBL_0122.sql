-- BODYSHOP-INS-RECON-001 E1 / DBL-0122 — effective liability + component sums (matcher v3 shadow)

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_effective_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(sum(
    CASE p_component
      WHEN 'MAIN' THEN
        CASE
          WHEN e.payment_component = 'GST_ONLY' THEN 0
          WHEN e.payment_component = 'MAIN' THEN COALESCE(e.net_advised_inr, e.net_inr)
          WHEN e.payment_component IS NULL AND e.event_type = 'payment_advisory'
            AND NOT (COALESCE(e.gst_inr, 0) > 0.01 AND abs(COALESCE(e.net_inr, 0) - COALESCE(e.gst_inr, 0)) <= 0.02)
            THEN e.net_inr
          ELSE 0
        END
      WHEN 'GST' THEN
        CASE
          WHEN e.event_type = 'payment_advisory' AND COALESCE(e.excluded_from_post, false) = false
            THEN COALESCE(e.gst_inr, 0)
          ELSE 0
        END
      WHEN 'TDS' THEN COALESCE(e.tds_inr, 0)
      WHEN 'LIABILITY' THEN
        COALESCE(e.liability_amount_inr, e.do_amount_inr, CASE WHEN e.event_type = 'insurance_do' THEN e.net_inr END)
      ELSE 0
    END
  ), 0)
  FROM public.insurance_recon_events e
  WHERE e.match_key = p_match_key
    AND e.effective_status = 'active'
    AND public.insurance_recon_event_is_operational(e.source_event_id)
    AND NOT (
      e.event_type = 'exception'
      OR (e.event_type = 'payment_advisory' AND COALESCE(e.excluded_from_post, false))
    );
$$;

COMMENT ON FUNCTION public.sum_insurance_recon_effective_component(text, text) IS
  'E1 shadow: component-aware sums; supersession via effective_status + corrections (future join).';

-- Shadow report RPC (read-only, no claim_status mutation)
CREATE OR REPLACE FUNCTION public.compare_insurance_recon_matcher_v2_v3(p_match_key text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_v2 jsonb;
  v_v3 jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_view() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'suggested_main', cs.suggested_main,
    'suggested_gst', cs.suggested_gst,
    'suggested_tds', cs.suggested_tds
  )
  INTO v_v2
  FROM public.insurance_recon_claim_status cs
  WHERE cs.match_key = p_match_key;

  v_v3 := jsonb_build_object(
    'effective_main', public.sum_insurance_recon_effective_component(p_match_key, 'MAIN'),
    'effective_gst', public.sum_insurance_recon_effective_component(p_match_key, 'GST'),
    'effective_tds', public.sum_insurance_recon_effective_component(p_match_key, 'TDS'),
    'effective_liability', public.sum_insurance_recon_effective_component(p_match_key, 'LIABILITY')
  );

  RETURN jsonb_build_object('match_key', p_match_key, 'matcher_v2', v_v2, 'matcher_v3_shadow', v_v3);
END;
$$;