CREATE OR REPLACE FUNCTION public.insurance_recon_p2_shadow_classify_batch_scoped(
  p_limit integer,
  p_pilot_only boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE r record; v_cls jsonb; v_n int := 0; v_mk text;
BEGIN
  FOR r IN
    SELECT e.id, e.match_key
    FROM public.insurance_recon_events e
    WHERE e.event_type = 'payment_advisory' AND coalesce(e.excluded_from_post, false) = false
      AND e.effective_status = 'active'
      AND e.match_key IS NOT NULL
      AND (
        NOT p_pilot_only
        OR e.match_key IN (SELECT public.insurance_recon_pilot_match_keys())
      )
    ORDER BY e.id DESC
    LIMIT greatest(1, least(p_limit, 5000))
  LOOP
    IF NOT public.insurance_recon_p2_classification_active_for_key(r.match_key) THEN
      CONTINUE;
    END IF;
    v_cls := public.insurance_recon_p2_classify_event(r.id);
    IF v_cls ? 'error' OR coalesce((v_cls->>'skipped')::boolean, false) THEN
      CONTINUE;
    END IF;
    PERFORM public.insurance_recon_record_payment_classification(
      r.id, v_cls->>'rule_id', v_cls->>'inferred_component', v_cls->>'confidence', v_cls
    );
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('classified', v_n, 'pilot_only', p_pilot_only);
END;
$$;