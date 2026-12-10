-- DBL-0181 production population snapshot (read-only).

SELECT jsonb_build_object(
  'icici_mot18422616', jsonb_build_object(
    'repair_card_id', (SELECT repair_card_id FROM public.insurance_recon_claim_status WHERE match_key = 'ICICI Lombard|MOT18422616'),
    'eff_main', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'MAIN'),
    'eff_tds', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'TDS'),
    'eff_gst', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'GST'),
    'has_validated', public.bodyshop_recon_has_validated_payment_advice('ICICI Lombard|MOT18422616'),
    'sync_dry_run', public.sync_bodyshop_insurance_recon_for_card(1627, true, false)
  ),
  'deferred_cohort', (
    SELECT jsonb_build_object(
      'linked_with_validated_advice', count(*) FILTER (
        WHERE cs.repair_card_id IS NOT NULL
        AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      ),
      'linked_without_validated_before_partial', count(*) FILTER (
        WHERE cs.repair_card_id IS NOT NULL
        AND coalesce(cs.effective_main, 0) < 0.01
        AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      ),
      'total_deferred_signal_keys', count(*)
    )
    FROM public.insurance_recon_claim_status cs
    WHERE EXISTS (
      SELECT 1 FROM public.insurance_recon_events e
      WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
      AND (
        e.source_event_id ILIKE '%deferred-gst%'
        OR e.evidence_type ILIKE '%stated base%'
        OR e.email_subject ILIKE '%deferred GST%'
        OR e.payload::text ILIKE '%deferred_gst%'
        OR (e.event_type = 'payment_advisory' AND e.excluded_from_post)
      )
    )
  ),
  'partial_excluded_advice_keys_with_main', (
    SELECT count(DISTINCT e.match_key)
    FROM public.insurance_recon_events e
    WHERE e.event_type = 'payment_advisory'
      AND e.excluded_from_post
      AND e.effective_status = 'active'
      AND public.sum_insurance_recon_partial_advisory_component(e.match_key, 'MAIN') > 0.01
  )
) AS dbl_0181_population_report;