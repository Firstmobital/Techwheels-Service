-- DBL-0179d: corroboration regressions (production-safe readbacks).

DO $$
DECLARE
  v_tds numeric;
  v_on boolean;
BEGIN
  v_on := public.insurance_recon_engine_interpret_extracted_enabled();
  IF NOT v_on THEN
    RAISE EXCEPTION 'engine_interpret_extracted_payment must be on';
  END IF;

  -- Controlled batch cards (post-0179c/d targets)
  v_tds := public.sum_insurance_recon_effective_component('Shriram General|100003127N0150247', 'TDS');
  IF abs(v_tds - 1579) > 0.02 THEN RAISE EXCEPTION 'Shriram TDS want 1579 got %', v_tds; END IF;

  v_tds := public.sum_insurance_recon_effective_component('SBI General|MVO4386641', 'TDS');
  IF abs(v_tds - 268) > 0.02 THEN RAISE EXCEPTION 'SBI 1580 TDS want 268 got %', v_tds; END IF;

  v_tds := public.sum_insurance_recon_effective_component('Tata AIG|TP20045199', 'TDS');
  IF abs(v_tds - 137.4) > 0.02 THEN RAISE EXCEPTION 'Tata 1685 TDS want 137.40 got %', v_tds; END IF;

  v_tds := public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18337158', 'TDS');
  IF abs(v_tds - 1189) > 0.02 THEN RAISE EXCEPTION 'ICICI 1335 extract-only TDS want 1189 got %', v_tds; END IF;

  -- Corroboration pairs from batch
  IF NOT public.insurance_recon_mailbox_extract_corroborates_advisory(3523, 3436) THEN
    RAISE EXCEPTION 'expected Shriram mailbox 3523 to corroborate advisory 3436';
  END IF;
  IF NOT public.insurance_recon_mailbox_extract_corroborates_advisory(3522, 3455) THEN
    RAISE EXCEPTION 'expected Tata DO-mailbox 3522 to corroborate payment advisory 3455 (single tranche)';
  END IF;

  -- No population-wide advisory+extract TDS stack (0179c regression)
  IF EXISTS (
    WITH keyed AS (
      SELECT DISTINCT match_key FROM public.insurance_recon_events WHERE match_key IS NOT NULL AND effective_status = 'active'
    ),
    metrics AS (
      SELECT k.match_key,
        public.sum_insurance_recon_effective_component(k.match_key, 'TDS')::numeric AS eff_tds,
        public.sum_insurance_recon_engine_extracted_component(k.match_key, 'TDS')::numeric AS extract_tds,
        (SELECT coalesce(sum(e.tds_inr), 0) FROM public.insurance_recon_events e
          WHERE e.match_key = k.match_key AND e.event_type = 'payment_advisory'
            AND NOT coalesce(e.excluded_from_post, false) AND e.effective_status = 'active')::numeric AS adv_tds
      FROM keyed k
    )
    SELECT 1 FROM metrics
    WHERE eff_tds > 0.01 AND extract_tds > 0.01 AND adv_tds > 0.01 AND eff_tds > adv_tds + 0.02
  ) THEN
    RAISE EXCEPTION 'TDS stack regression: eff_tds > adv_tds with active extract';
  END IF;
END $$;

SELECT public.sync_bodyshop_insurance_recon_interpreted_keys(1) AS batch_sample;