-- DBL-0186: Align integrity, UTR, mail DO and matcher stamps with DBL-0183 partial-advisory
-- authority for independently validated MAIN/TDS when source rows remain excluded_from_post.
-- Dot payloads and exclusion flags are immutable; engine interpretation only.

CREATE OR REPLACE FUNCTION public.insurance_recon_partial_authority_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261210-dbl-0186';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_event_partial_validated_financial(p_event_id bigint)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  e public.insurance_recon_events%ROWTYPE;
  v_main numeric;
  v_tds numeric;
BEGIN
  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN false;
  END IF;

  SELECT * INTO e FROM public.insurance_recon_events WHERE id = p_event_id;
  IF NOT FOUND
    OR e.event_type <> 'payment_advisory'
    OR NOT coalesce(e.excluded_from_post, false)
    OR e.effective_status <> 'active'
    OR NOT public.insurance_recon_event_is_operational(e.source_event_id)
  THEN
    RETURN false;
  END IF;

  IF lower(btrim(coalesce(e.evidence_type, ''))) IN ('batch control', 'bank advice only') THEN
    RETURN false;
  END IF;

  v_main := public.insurance_recon_event_partial_component_inr(
    'MAIN', e.event_type, e.excluded_from_post, e.evidence_type,
    e.net_inr, e.net_advised_inr, e.gst_inr, e.tds_inr, e.payment_component,
    e.gmail_references, e.payment_notes,
    coalesce(e.payload, '{}'::jsonb) || jsonb_build_object('match_key', e.match_key),
    e.utr, NULL, false
  );
  v_tds := public.insurance_recon_event_partial_component_inr(
    'TDS', e.event_type, e.excluded_from_post, e.evidence_type,
    e.net_inr, e.net_advised_inr, e.gst_inr, e.tds_inr, e.payment_component,
    e.gmail_references, e.payment_notes,
    coalesce(e.payload, '{}'::jsonb) || jsonb_build_object('match_key', e.match_key),
    e.utr, NULL, false
  );

  RETURN coalesce(v_main, 0) > 0.01 OR coalesce(v_tds, 0) > 0.01;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_event_partial_validated_financial(bigint) IS
  'True when excluded payment_advisory still contributes MAIN/TDS under DBL-0183 partial authority (not batch/bank).';

CREATE OR REPLACE FUNCTION public.insurance_recon_advised_net_inr_for_integrity(p_match_key text)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_postable_net numeric;
  v_partial_main numeric;
  v_eff_gst numeric;
BEGIN
  SELECT coalesce(sum(e.net_inr), 0) INTO v_postable_net
  FROM public.insurance_recon_events e
  WHERE e.match_key = btrim(p_match_key)
    AND e.event_type = 'payment_advisory'
    AND e.effective_status = 'active'
    AND NOT coalesce(e.excluded_from_post, false);

  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN round(coalesce(v_postable_net, 0), 2);
  END IF;

  v_partial_main := coalesce(
    public.sum_insurance_recon_partial_advisory_component(btrim(p_match_key), 'MAIN'),
    0
  );
  v_eff_gst := coalesce(public.sum_insurance_recon_effective_component(btrim(p_match_key), 'GST'), 0);

  IF v_partial_main > 0.01 AND coalesce(v_postable_net, 0) <= 0.01 THEN
    RETURN round(v_partial_main + v_eff_gst, 2);
  END IF;

  RETURN round(coalesce(v_postable_net, 0), 2);
END;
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
  v_compare_net numeric;
  v_partial_main numeric;
  v_out jsonb := coalesce(p_integrity, '{}'::jsonb);
  v_gst_unresolved boolean := false;
BEGIN
  v_eff_total := coalesce(p_eff_main, 0) + coalesce(p_eff_gst, 0);
  v_partial_main := CASE
    WHEN public.insurance_recon_cumulative_partial_payment_active() THEN
      coalesce(public.sum_insurance_recon_partial_advisory_component(btrim(p_match_key), 'MAIN'), 0)
    ELSE 0
  END;

  IF public.insurance_recon_p2_classification_active_for_key(p_match_key) THEN
    v_compare_net := public.insurance_recon_advised_net_inr_for_integrity(p_match_key);

    IF abs(coalesce(v_compare_net, 0) - v_eff_total) > 0.05 THEN
      v_out := v_out || jsonb_build_object(
        'gst_double_count_risk', true,
        'advised_total_mismatch_inr', round(coalesce(v_compare_net, 0) - v_eff_total, 2),
        'gst_integrity_mode', 'p2_net_sum_compare'
      );
      v_out := v_out - 'partial_advisory_authority';
      v_out := v_out - 'p2_tranche_split';
    ELSE
      v_out := v_out || jsonb_build_object(
        'gst_integrity_mode', 'p2_net_sum_compare'
      );
      v_out := v_out - 'gst_double_count_risk';
      v_out := v_out - 'advised_total_mismatch_inr';
      IF v_partial_main > 0.01 THEN
        v_out := v_out || jsonb_build_object(
          'partial_advisory_authority', true,
          'partial_authority_revision', public.insurance_recon_partial_authority_revision()
        );
      ELSE
        v_out := v_out || jsonb_build_object('p2_tranche_split', true);
        v_out := v_out - 'partial_advisory_authority';
      END IF;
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
    v_gst_unresolved := true;
  ELSE
    v_out := v_out - 'gst_payment_unknown';
  END IF;

  IF v_partial_main > 0.01
    AND coalesce(p_eff_gst, 0) <= 0.01
    AND (
      v_gst_unresolved
      OR EXISTS (
        SELECT 1
        FROM public.insurance_recon_events ex
        WHERE ex.match_key = btrim(p_match_key)
          AND ex.effective_status = 'active'
          AND ex.event_type = 'exception'
          AND (
            ex.source_event_id ILIKE '%gst-component-basis%'
            OR coalesce(ex.evidence_type, '') ILIKE '%source_exception%'
          )
      )
    )
  THEN
    v_out := v_out || jsonb_build_object('gst_component_unresolved', true);
  ELSE
    v_out := v_out - 'gst_component_unresolved';
  END IF;

  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_resolve_advice_utr(p_match_key text)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH adv AS (
    SELECT e.utr, e.payment_notes, e.payload, 0 AS src_ord, e.ingested_at
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type = 'payment_advisory'
      AND e.effective_status = 'active'
      AND NOT coalesce(e.excluded_from_post, false)
    UNION ALL
    SELECT e.utr, e.payment_notes, e.payload, 1 AS src_ord, e.ingested_at
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type = 'payment_advisory'
      AND e.effective_status = 'active'
      AND coalesce(e.excluded_from_post, false)
      AND public.insurance_recon_event_partial_validated_financial(e.id)
  ),
  ordered AS (
    SELECT * FROM adv
    ORDER BY src_ord, ingested_at DESC NULLS LAST
  ),
  candidates AS (
    SELECT nullif(btrim(a.utr), '') AS ref, 1 AS ord FROM ordered a WHERE nullif(btrim(a.utr), '') IS NOT NULL
    UNION ALL
    SELECT nullif(btrim(a.payload->>'utr'), ''), 2 FROM ordered a
    UNION ALL
    SELECT nullif(btrim(a.payload->>'payment_utr'), ''), 3 FROM ordered a
    UNION ALL
    SELECT nullif(btrim(a.payload->>'bank_utr'), ''), 4 FROM ordered a
    UNION ALL
    SELECT nullif(btrim(a.payload->>'utr_number'), ''), 5 FROM ordered a
    UNION ALL
    SELECT nullif(btrim(a.payload->>'neft_reference'), ''), 6 FROM ordered a
    UNION ALL
    SELECT public.insurance_recon_extract_utr_from_text(a.payment_notes), 7 FROM ordered a
    UNION ALL
    SELECT public.insurance_recon_extract_utr_from_text(a.payload->>'payment_notes'), 8 FROM ordered a
  )
  SELECT ref
  FROM candidates
  WHERE ref IS NOT NULL AND btrim(ref) <> ''
  ORDER BY ord
  LIMIT 1;
$$;

COMMENT ON FUNCTION public.insurance_recon_resolve_advice_utr(text) IS
  'UTR from postable advisories, else DBL-0183 partial-validated excluded advisories (not batch/bank).';

CREATE OR REPLACE FUNCTION public._insurance_recon_effective_mail_do(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT round(coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr), 2)
    FROM public.insurance_recon_events e
   WHERE e.match_key = btrim(p_match_key)
     AND e.event_type = 'insurance_do'
     AND e.effective_status = 'active'
     AND coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr, 0) > 0.01
   ORDER BY
     CASE WHEN NOT coalesce(e.excluded_from_post, false) THEN 0 ELSE 1 END,
     coalesce(e.email_date_ist, e.payment_date) DESC NULLS LAST,
     e.ingested_at DESC,
     e.id DESC
   LIMIT 1;
$$;

COMMENT ON FUNCTION public._insurance_recon_effective_mail_do(text) IS
  'Explicit DO liability from insurance_do rows; prefers non-excluded, includes excluded when no postable DO (DBL-0186).';

-- Refresh claim_status rows where partial authority applies but integrity/REF was stale.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE coalesce(cs.effective_main, 0) > 0.01
      AND NOT EXISTS (
        SELECT 1
        FROM public.insurance_recon_events e
        WHERE e.match_key = cs.match_key
          AND e.event_type = 'payment_advisory'
          AND e.effective_status = 'active'
          AND NOT coalesce(e.excluded_from_post, false)
      )
  LOOP
    PERFORM public.refresh_insurance_recon_match(r.match_key);
  END LOOP;
END;
$$;