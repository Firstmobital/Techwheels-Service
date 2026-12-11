-- DBL-0190: Bajaj workbook + OC4669 regression
DO $$
DECLARE
  v_key text := 'Bajaj General|OC271401180100004669';
  v_main numeric;
  v_tds numeric;
  v_gst numeric;
  v_has boolean;
  v_sample jsonb;
BEGIN
  v_sample := public.insurance_recon_derive_mailbox_extract_semantics(
    jsonb_build_object(
      'rows', jsonb_build_array(
        jsonb_build_object('payment_amount_printed', '2915', 'tds_printed', '60', 'gst_hold_printed', '535', 'gst_paid_printed', '0'),
        jsonb_build_object('payment_amount_printed', '4445', 'tds_printed', '91', 'gst_hold_printed', '816', 'gst_paid_printed', '0'),
        jsonb_build_object('payment_amount_printed', '11722', 'tds_printed', '240', 'gst_hold_printed', '2153', 'gst_paid_printed', '0')
      )
    ),
  null, null, null);

  IF abs(coalesce((v_sample->>'main_inr')::numeric, 0) - 19082) > 0.02 THEN
    RAISE EXCEPTION 'FAIL dbl0190 sample main expected 19082 got %', v_sample->>'main_inr';
  END IF;
  IF abs(coalesce((v_sample->>'tds_inr')::numeric, 0) - 391) > 0.02 THEN
    RAISE EXCEPTION 'FAIL dbl0190 sample tds expected 391 got %', v_sample->>'tds_inr';
  END IF;
  IF coalesce((v_sample->>'deferred_gst_liability_inr')::numeric, 0) < 3500 THEN
    RAISE EXCEPTION 'FAIL dbl0190 sample deferred gst expected ~3504 got %', v_sample->>'deferred_gst_liability_inr';
  END IF;

  v_main := public.sum_insurance_recon_effective_component(v_key, 'MAIN');
  v_tds := public.sum_insurance_recon_effective_component(v_key, 'TDS');
  v_gst := public.sum_insurance_recon_effective_component(v_key, 'GST');
  v_has := public.bodyshop_recon_has_validated_payment_advice(v_key);

  IF NOT v_has THEN
    RAISE EXCEPTION 'FAIL oc4669 has_validated_payment_advice expected true (main=% tds=% gst=%)', v_main, v_tds, v_gst;
  END IF;
  IF abs(v_main - 19082) > 0.02 THEN
    RAISE EXCEPTION 'FAIL oc4669 effective MAIN expected 19082 got %', v_main;
  END IF;
  IF abs(v_tds - 391) > 0.02 THEN
    RAISE EXCEPTION 'FAIL oc4669 effective TDS expected 391 got %', v_tds;
  END IF;
  IF abs(v_gst) > 0.02 THEN
    RAISE EXCEPTION 'FAIL oc4669 effective GST expected 0 (deferred hold) got %', v_gst;
  END IF;

  RAISE NOTICE 'PASS dbl0190 bajaj workbook semantics oc4669 main=% tds=%', v_main, v_tds;
END;
$$;