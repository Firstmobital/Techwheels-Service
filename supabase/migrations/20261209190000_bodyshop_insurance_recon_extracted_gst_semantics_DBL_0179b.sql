-- DBL-0179b — Distinguish unknown GST payment vs confirmed zero in extracted_payment.

CREATE OR REPLACE FUNCTION public.insurance_recon_extracted_gst_effective_inr(p_extracted jsonb)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN p_extracted IS NULL THEN NULL
    WHEN lower(btrim(coalesce(p_extracted->>'gst_payment_status', ''))) = 'unknown' THEN NULL
    WHEN lower(btrim(coalesce(p_extracted->>'gst_payment_status', ''))) IN (
      'confirmed_zero', 'deferred_liability_only', 'not_applicable'
    ) THEN 0
    WHEN lower(btrim(coalesce(p_extracted->>'gst_payment_status', ''))) = 'paid' THEN
      greatest(coalesce(nullif(p_extracted->>'gst_payment_inr', '')::numeric, 0), 0)
    WHEN (p_extracted ? 'gst_payment_inr')
      AND nullif(btrim(p_extracted->>'gst_payment_inr'), '') IS NOT NULL
      THEN (p_extracted->>'gst_payment_inr')::numeric
  WHEN coalesce(nullif(p_extracted->>'gst_payment_confirmed', '')::boolean, false)
      AND coalesce(nullif(p_extracted->>'gst_payment_inr', '')::numeric, 0) = 0 THEN 0
    WHEN coalesce(nullif(p_extracted->>'deferred_gst_liability_inr', '')::numeric, 0) > 0.01
      AND NOT (p_extracted ? 'gst_payment_inr')
      AND lower(btrim(coalesce(p_extracted->>'gst_payment_status', ''))) <> 'paid' THEN NULL
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_match_has_unknown_gst_payment(p_match_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.insurance_recon_events e
    CROSS JOIN LATERAL public.insurance_recon_normalize_extracted_payment(e.payload) AS xp
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND e.event_type IN ('mailbox_evidence', 'exception')
      AND xp IS NOT NULL
      AND public.insurance_recon_extracted_gst_effective_inr(xp) IS NULL
      AND (
        coalesce(nullif(xp->>'main_inr', '')::numeric, 0) > 0.01
        OR coalesce(nullif(xp->>'deferred_gst_liability_inr', '')::numeric, 0) > 0.01
      )
  );
$$;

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

  IF public.insurance_recon_match_has_unknown_gst_payment(p_match_key) THEN
    v_out := v_out || jsonb_build_object('gst_payment_unknown', true);
  ELSE
    v_out := v_out - 'gst_payment_unknown';
  END IF;

  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_engine_extracted_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH extracted AS (
    SELECT
      e.id,
      e.utr,
      e.payment_date,
      e.payment_component,
      public.insurance_recon_normalize_extracted_payment(e.payload) AS xp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND e.event_type IN ('mailbox_evidence', 'exception')
      AND public.insurance_recon_normalize_extracted_payment(e.payload) IS NOT NULL
      AND public.insurance_recon_engine_interpret_extracted_enabled()
  ),
  shaped AS (
    SELECT
      x.id,
      x.utr,
      x.payment_date,
      x.payment_component,
      nullif(x.xp->>'main_inr', '')::numeric AS main_inr,
      nullif(x.xp->>'tds_inr', '')::numeric AS tds_inr,
      public.insurance_recon_extracted_gst_effective_inr(x.xp) AS gst_effective,
      public.insurance_recon_financial_duplicate_fingerprint(
        x.utr,
        nullif(x.xp->>'main_inr', '')::numeric,
        public.insurance_recon_extracted_gst_effective_inr(x.xp),
        'MAIN',
        x.payment_date
      ) AS fin_fp
    FROM extracted x
  ),
  advisory_fp AS (
    SELECT DISTINCT public.insurance_recon_financial_duplicate_fingerprint(
      e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
    ) AS fin_fp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type = 'payment_advisory'
      AND e.effective_status = 'active'
      AND NOT e.excluded_from_post
      AND public.insurance_recon_event_is_operational(e.source_event_id)
  ),
  deduped AS (
    SELECT s.*
    FROM shaped s
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.insurance_recon_events a
      WHERE a.match_key = btrim(p_match_key)
        AND a.event_type = 'payment_advisory'
        AND a.effective_status = 'active'
        AND NOT a.excluded_from_post
        AND public.insurance_recon_event_is_operational(a.source_event_id)
        AND coalesce(s.main_inr, 0) > 0.01
        AND abs(coalesce(a.net_inr, 0) - coalesce(s.main_inr, 0)) <= 0.01
        AND (
          s.utr IS NULL
          OR a.utr IS NULL
          OR upper(btrim(a.utr)) = upper(btrim(s.utr))
        )
    )
    AND (
      NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR s.fin_fp IS NULL
      OR s.fin_fp NOT IN (SELECT fin_fp FROM advisory_fp WHERE fin_fp IS NOT NULL)
      OR s.id = (
        SELECT min(s2.id) FROM shaped s2
        WHERE s2.fin_fp IS NOT NULL AND s2.fin_fp = s.fin_fp
      )
    )
  )
  SELECT coalesce(sum(
    CASE p_component
      WHEN 'MAIN' THEN coalesce(d.main_inr, 0)
      WHEN 'TDS' THEN coalesce(d.tds_inr, 0)
      WHEN 'GST' THEN d.gst_effective
      ELSE 0
    END
  ), 0)
  FROM deduped d
  WHERE CASE WHEN p_component = 'GST' THEN d.gst_effective IS NOT NULL ELSE true END;
$$;