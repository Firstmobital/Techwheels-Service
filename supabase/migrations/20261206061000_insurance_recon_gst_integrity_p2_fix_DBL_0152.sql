-- P2 GST integrity: compare advised net sum vs effective main+gst (not raw main+gst double-count).

CREATE OR REPLACE FUNCTION public.insurance_recon_integrity_advice_flags(
  p_match_key text,
  p_raw_main numeric,
  p_raw_gst numeric,
  p_eff_main numeric,
  p_eff_gst numeric,
  p_integrity jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_raw_total numeric;
  v_eff_total numeric;
  v_raw_net_sum numeric;
  v_out jsonb := coalesce(p_integrity, '{}'::jsonb);
BEGIN
  v_eff_total := coalesce(p_eff_main, 0) + coalesce(p_eff_gst, 0);

  IF public.insurance_recon_p2_classification_active_for_key(p_match_key) THEN
    SELECT coalesce(sum(e.net_inr), 0) INTO v_raw_net_sum
    FROM public.insurance_recon_events e
    WHERE e.match_key = p_match_key
      AND e.event_type = 'payment_advisory'
      AND e.effective_status = 'active'
      AND NOT coalesce(e.excluded_from_post, false);

    IF abs(coalesce(v_raw_net_sum, 0) - v_eff_total) > 0.05 THEN
      v_out := v_out || jsonb_build_object(
        'gst_double_count_risk', true,
        'advised_total_mismatch_inr', round(coalesce(v_raw_net_sum, 0) - v_eff_total, 2),
        'gst_integrity_mode', 'p2_net_sum_compare'
      );
    ELSE
      v_out := v_out || jsonb_build_object(
        'p2_tranche_split', true,
        'gst_integrity_mode', 'p2_net_sum_compare'
      );
      v_out := v_out - 'gst_double_count_risk';
    END IF;
  ELSE
    v_raw_total := coalesce(p_raw_main, 0) + coalesce(p_raw_gst, 0);
    IF abs(coalesce(p_raw_main, 0) - coalesce(p_eff_main, 0)) > 0.02
      OR abs(coalesce(p_raw_gst, 0) - coalesce(p_eff_gst, 0)) > 0.02
    THEN
      v_out := v_out || jsonb_build_object('gst_double_count_risk', true, 'gst_integrity_mode', 'legacy_component');
    END IF;
  END IF;
  RETURN v_out;
END;
$$;