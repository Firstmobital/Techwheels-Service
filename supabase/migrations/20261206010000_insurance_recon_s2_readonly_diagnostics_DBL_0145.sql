-- S2: Read-only production diagnostics (STABLE — no event mutation, no refresh, no persist).
-- Deploy after S1 (0140+0143). Writable batch classify remains in DBL-0142 (local / gated).
CREATE OR REPLACE FUNCTION public.insurance_recon_shadow_classify_event(p_event_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  e public.insurance_recon_events%ROWTYPE;
  v_component text;
  v_rule text := 'shadow:readonly';
  v_issues jsonb := '[]'::jsonb;
  v_src_gst numeric;
BEGIN
  SELECT * INTO e FROM public.insurance_recon_events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'event_not_found');
  END IF;
  IF e.event_type <> 'payment_advisory' THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'not_payment_advisory');
  END IF;
  IF COALESCE(e.excluded_from_post, false) THEN
    RETURN jsonb_build_object('inferred_component', 'EXCLUDED', 'rule_id', 'shadow:excluded', 'issues', v_issues);
  END IF;
  v_component := COALESCE(nullif(btrim(e.payment_component), ''),
    public.insurance_recon_infer_payment_component(e.event_type, e.net_inr, e.gst_inr, e.excluded_from_post));
  v_src_gst := COALESCE(e.gst_inr, (e.payload->'source_workbook'->>'service_tax_gst_inr')::numeric);
  IF e.source_event_id ~ 'approval-[0-9]+G$' OR COALESCE(e.gmail_references, '') ILIKE '%GST PAID%' THEN
    v_component := 'GST_ONLY';
    v_rule := 'shadow:bajaj_gst_paid';
  ELSIF COALESCE(e.gst_inr, 0) > 0 AND COALESCE(e.net_inr, 0) > 0 AND abs(e.gst_inr - e.net_inr) < 0.02 THEN
    v_component := 'GST_ONLY';
    v_rule := 'shadow:gst_equals_net';
  ELSIF COALESCE(e.gst_inr, 0) > 0 AND COALESCE(e.net_inr, 0) > 0 AND abs(e.gst_inr - e.net_inr) >= 0.02 THEN
    v_issues := v_issues || jsonb_build_array('combined_main_gst_on_row');
    v_rule := 'shadow:combined_row_review';
  END IF;
  IF v_src_gst > 0 AND COALESCE(e.gst_inr, 0) = 0 AND v_component = 'MAIN' THEN
    v_issues := v_issues || jsonb_build_array('workbook_gst_metadata_only');
  END IF;
  RETURN jsonb_build_object(
    'event_id', e.id,
    'match_key', e.match_key,
    'rule_id', v_rule,
    'inferred_component', v_component,
    'issues', v_issues,
    'readonly', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.insurance_recon_shadow_classify_event(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.insurance_recon_shadow_classify_event(bigint) TO authenticated, service_role;