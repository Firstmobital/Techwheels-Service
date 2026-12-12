-- DBL-0202 excluded partial capture

DO $$
DECLARE
  v_synth jsonb;
  v_partial numeric;
  v_main numeric;
  v_key text := 'ICICI Lombard|MOT18337158';
BEGIN
  v_synth := public.insurance_recon_synthetic_extract_for_excluded_payment_advisory(
    jsonb_build_object(
      'gross_inr', 70148,
      'match_key', v_key,
      'gmail_references',
        'Body Base Amount Paid INR 59,447.50 and expressly deferred GST INR 10,700.50. GrossAmount 70,148'
    ),
    1189,
    'IN22634101567979',
    'Body Base Amount Paid INR 59,447.50 and expressly deferred GST INR 10,700.50',
    'insurer_base_advice_deferred_gst_net_basis_unverified'
  );

  IF nullif(v_synth->>'base_amount_paid_labeled_raw', '')::numeric IS NULL THEN
    RAISE EXCEPTION 'synthetic extract missing base';
  END IF;

  v_partial := public.insurance_recon_event_partial_component_inr(
    'MAIN', 'payment_advisory', true,
    'insurer_base_advice_deferred_gst_net_basis_unverified',
    NULL, NULL, NULL, 1189, 'MAIN',
    'Body Base Amount Paid INR 59,447.50 and expressly deferred GST INR 10,700.50',
    NULL,
    jsonb_build_object('match_key', v_key, 'gross_inr', 70148),
    'IN22634101567979', NULL, false
  );

  IF abs(coalesce(v_partial, 0) - 58258.50) > 1.00 THEN
    RAISE EXCEPTION 'partial MAIN for MOT18337158 sample expected 58258.50 got %', v_partial;
  END IF;

  v_main := coalesce(public.sum_insurance_recon_effective_component(v_key, 'MAIN'), 0);
  IF abs(v_main - v_partial) > 1.00 AND v_main <= 0.01 THEN
    RAISE NOTICE 'prod effective_main for % = % (refresh may be pending)', v_key, v_main;
  ELSIF v_main > 0.01 AND abs(v_main - v_partial) > 2.00 THEN
    RAISE EXCEPTION 'prod effective_main % diverges from partial %', v_main, v_partial;
  END IF;
END $$;