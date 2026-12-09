-- DBL-0179: Dot capture vs engine interpretation boundary checks.
-- Card #1344 acceptance: MOT18359544 after extracted_payment enrich on deferred-GST exception.

SELECT public.insurance_recon_engine_interpret_extracted_enabled() AS engine_extract_on;

SELECT constraint_name, check_clause
  FROM information_schema.check_constraints
 WHERE constraint_name = 'insurance_recon_events_event_type_check';

DO $$
DECLARE
  v_key text := 'ICICI Lombard|MOT18359544';
  v_dup jsonb;
  v_has boolean;
  v_main numeric;
  v_tds numeric;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.insurance_recon_events
    WHERE match_key = v_key AND source_event_id LIKE '%exception-deferred-gst-1'
  ) THEN
    RAISE NOTICE 'SKIP: production event MOT18359544 deferred-gst not present';
    RETURN;
  END IF;

  SELECT public.ingest_insurance_recon_event(
    jsonb_build_object(
      'source_event_id', (
        SELECT source_event_id FROM public.insurance_recon_events
        WHERE match_key = v_key AND source_event_id LIKE '%exception-deferred-gst-1' LIMIT 1
      ),
      'extracted_payment', jsonb_build_object(
        'main_inr', 65148,
        'tds_inr', 1330,
        'deferred_gst_liability_inr', 11966,
        'gst_payment_inr', 0,
        'utr', 'IN22632734650828',
        'payment_date', '2026-11-23',
        'interpretation', 'engine_recovery_duplicate_enrich_test'
      ),
      'source_email_received_at', '2026-11-23T19:20:43+05:30'
    )
  ) INTO v_dup;

  IF coalesce(v_dup->>'status', '') <> 'duplicate' THEN
    RAISE EXCEPTION 'expected duplicate enrich got %', v_dup;
  END IF;

  PERFORM public.refresh_insurance_recon_match(v_key);

  v_has := public.bodyshop_recon_has_validated_payment_advice(v_key);
  v_main := public.sum_insurance_recon_effective_component(v_key, 'MAIN');
  v_tds := public.sum_insurance_recon_effective_component(v_key, 'TDS');

  IF NOT v_has OR v_main < 65147 OR v_tds < 1329 THEN
    RAISE EXCEPTION 'card 1344 acceptance failed has=% main=% tds=% dup=%',
      v_has, v_main, v_tds, v_dup;
  END IF;

  IF public.sum_insurance_recon_effective_component(v_key, 'GST') > 0.01 THEN
    RAISE EXCEPTION 'deferred GST must not count as GST payment';
  END IF;
END $$;

SELECT
  'dry_run_no_duplicate_post_1344' AS check_name,
  public.sync_bodyshop_insurance_recon_for_card(1344, true, true)::text AS sync_dry_run;

SELECT
  public.insurance_recon_extracted_gst_effective_inr('{"deferred_gst_liability_inr":1000}'::jsonb) IS NULL AS unknown_when_deferred_only,
  public.insurance_recon_extracted_gst_effective_inr(
    '{"gst_payment_inr":0,"gst_payment_status":"confirmed_zero"}'::jsonb
  ) = 0 AS confirmed_zero_gst,
  public.insurance_recon_extracted_gst_effective_inr(
    '{"gst_payment_inr":500,"gst_payment_status":"paid"}'::jsonb
  ) = 500 AS paid_gst;

SELECT count(*)::int AS multi_gmail_match_keys
FROM (
  SELECT match_key
  FROM public.insurance_recon_events
  WHERE match_key IS NOT NULL AND effective_status = 'active'
  GROUP BY match_key
  HAVING count(DISTINCT split_part(source_event_id, ':', 2)) > 1
) m;