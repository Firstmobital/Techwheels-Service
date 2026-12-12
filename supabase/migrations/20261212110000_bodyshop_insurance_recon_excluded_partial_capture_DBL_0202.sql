-- DBL-0202: Partial MAIN from excluded payment_advisory when UTR + capture exist but net_inr
-- was never populated (ICICI deferred-GST fund transfers and same pattern on other insurers).
-- Engine-only; Dot payloads and excluded_from_post unchanged.

CREATE OR REPLACE FUNCTION public.insurance_recon_excluded_partial_capture_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261212-dbl-0202';
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_regex_amount(p_text text, p_pattern text)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_m text[];
BEGIN
  IF p_text IS NULL OR btrim(p_text) = '' THEN
    RETURN NULL;
  END IF;
  v_m := regexp_match(p_text, p_pattern, 'i');
  IF v_m IS NULL OR coalesce(v_m[1], '') = '' THEN
    RETURN NULL;
  END IF;
  RETURN public._insurance_recon_parse_amount_text(v_m[1]);
END;
$$;

COMMENT ON FUNCTION public._insurance_recon_regex_amount(text, text) IS
  'Parse first regexp capture group as INR amount (DBL-0202).';

CREATE OR REPLACE FUNCTION public.insurance_recon_synthetic_extract_for_excluded_payment_advisory(
  p_payload jsonb,
  p_tds_inr numeric,
  p_utr text,
  p_gmail text,
  p_evidence_type text
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_xp jsonb;
  v_gross numeric;
  v_base numeric;
  v_def numeric;
  v_notes text := coalesce(p_gmail, '');
  v_out jsonb;
BEGIN
  v_xp := public.insurance_recon_normalize_extracted_payment(COALESCE(p_payload, '{}'::jsonb));
  IF v_xp IS NOT NULL THEN
    v_base := nullif(btrim(v_xp->>'base_amount_paid_labeled_raw'), '')::numeric;
    v_def := coalesce(
      nullif(btrim(v_xp->>'deferred_gst_liability_inr'), '')::numeric,
      nullif(btrim(v_xp->>'deferred_gst_raw'), '')::numeric
    );
    IF nullif(btrim(v_xp->>'main_inr'), '')::numeric > 0.01 THEN
      RETURN v_xp;
    END IF;
  ELSE
    v_xp := '{}'::jsonb;
  END IF;

  v_gross := coalesce(
    nullif(btrim(p_payload->>'gross_inr'), '')::numeric,
    nullif(btrim(v_xp->>'gross_inr'), '')::numeric
  );

  IF v_base IS NULL THEN
    v_base := public._insurance_recon_regex_amount(
      v_notes,
      'body\s+base\s+amount\s+paid\s+inr\s*([0-9][0-9,]*\.?[0-9]*)'
    );
  END IF;
  IF v_base IS NULL THEN
    v_base := public._insurance_recon_regex_amount(
      v_notes,
      'main/base\s+inr\s*([0-9][0-9,]*\.?[0-9]*)'
    );
  END IF;
  IF v_base IS NULL THEN
    v_base := public._insurance_recon_regex_amount(
      v_notes,
      'base\s+amount\s+paid[^0-9]{0,40}([0-9][0-9,]*\.?[0-9]*)'
    );
  END IF;
  IF v_base IS NULL THEN
    v_base := public._insurance_recon_regex_amount(
      v_notes,
      'base\s+claim\s+amount\s*([0-9][0-9,]*\.?[0-9]*)'
    );
  END IF;

  IF v_def IS NULL THEN
    v_def := public._insurance_recon_regex_amount(
      v_notes,
      'expressly\s+deferred\s+gst\s+inr\s*([0-9][0-9,]*\.?[0-9]*)'
    );
  END IF;
  IF v_def IS NULL THEN
    v_def := public._insurance_recon_regex_amount(
      v_notes,
      'defers\s+gst\s+inr\s*([0-9][0-9,]*\.?[0-9]*)'
    );
  END IF;
  IF v_def IS NULL THEN
    v_def := public._insurance_recon_regex_amount(v_notes, 'total_gst_amount\s*([0-9][0-9,]*\.?[0-9]*)');
  END IF;
  IF v_def IS NULL THEN
    v_def := public._insurance_recon_regex_amount(
      v_notes,
      'deferred\s+gst\s+inr\s*([0-9][0-9,]*\.?[0-9]*)'
    );
  END IF;

  IF coalesce(v_base, 0) <= 0.01
    AND coalesce(v_gross, 0) > 0.01
    AND coalesce(v_def, 0) > 0.01 THEN
    v_base := round(v_gross - v_def, 2);
  END IF;

  IF coalesce(v_base, 0) <= 0.01 AND coalesce(v_gross, 0) > 0.01
    AND coalesce(p_tds_inr, 0) > 0.01
    AND (
      lower(coalesce(p_evidence_type, '')) LIKE '%deferred%'
      OR v_notes LIKE '%deferred gst%'
      OR v_notes LIKE '%base amount paid%'
    )
  THEN
    v_base := v_gross;
  END IF;

  IF coalesce(v_base, 0) <= 0.01 THEN
    RETURN NULL;
  END IF;

  v_out := v_xp || jsonb_strip_nulls(jsonb_build_object(
    'base_amount_paid_labeled_raw', v_base,
    'deferred_gst_liability_inr', CASE WHEN v_def > 0.01 THEN v_def ELSE NULL END,
    'deferred_gst_raw', CASE WHEN v_def > 0.01 THEN v_def ELSE NULL END,
    'tds_inr', CASE WHEN coalesce(p_tds_inr, 0) > 0.01 THEN round(p_tds_inr, 2) ELSE NULL END,
    'tds_raw', CASE WHEN coalesce(p_tds_inr, 0) > 0.01 THEN round(p_tds_inr, 2) ELSE NULL END,
    'gst_payment_inr', 0,
    'gst_payment_status', 'deferred_liability_only',
    'utr', nullif(btrim(p_utr), ''),
    'synthetic_excluded_partial_capture', public.insurance_recon_excluded_partial_capture_revision()
  ));

  RETURN v_out;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_synthetic_extract_for_excluded_payment_advisory(jsonb, numeric, text, text, text) IS
  'Build extracted_payment-shaped json from excluded payment_advisory columns + ingest notes (DBL-0202).';

CREATE OR REPLACE FUNCTION public.insurance_recon_event_partial_component_inr(
  p_component text,
  p_event_type text,
  p_excluded_from_post boolean,
  p_evidence_type text,
  p_net_inr numeric,
  p_net_advised_inr numeric,
  p_gst_inr numeric,
  p_tds_inr numeric,
  p_payment_component text,
  p_gmail_references text,
  p_payment_notes text,
  p_payload jsonb,
  p_utr text,
  p_p2_inferred text,
  p_p5_on boolean
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_comp text := upper(btrim(p_component));
  v_match text;
  v_claim text;
  v_mail_do numeric;
  v_notes text := lower(coalesce(p_payment_notes, '') || ' ' || coalesce(p_gmail_references, '') || ' ' || coalesce(p_evidence_type, ''));
  v_xp jsonb;
  v_synth jsonb;
  v_main_net numeric;
  v_cand numeric;
BEGIN
  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN NULL;
  END IF;

  IF p_event_type = 'payment_advisory' AND coalesce(p_excluded_from_post, false) THEN
    IF lower(btrim(coalesce(p_evidence_type, ''))) IN ('batch control', 'bank advice only') THEN
      RETURN NULL;
    END IF;

    IF v_comp = 'MAIN' THEN
      v_cand := NULL;
      IF coalesce(p_net_inr, 0) > 0.01 AND coalesce(p_gst_inr, 0) <= 0.01
        AND (
          v_notes LIKE '%stated base%'
          OR v_notes LIKE '%base amount paid%'
          OR v_notes LIKE '%defers gst%'
          OR v_notes LIKE '%deferred gst%'
          OR coalesce(p_evidence_type, '') ILIKE '%stated base%'
          OR nullif(btrim(p_utr), '') IS NOT NULL
        )
        AND NOT (v_notes LIKE '%not an exact verified main net%') THEN
        v_cand := coalesce(p_net_advised_inr, p_net_inr);
      END IF;
      IF v_cand IS NOT NULL THEN
        v_match := nullif(btrim(p_payload->>'match_key'), '');
        IF v_match IS NOT NULL THEN
          RETURN public.insurance_recon_finalize_main_component_inr(
            v_match, v_cand, p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
            p_evidence_type, p_payment_notes, p_gmail_references
          );
        END IF;
        v_main_net := public.insurance_recon_partial_gross_base_main_inr(
          p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
          p_evidence_type, p_payment_notes, p_gmail_references
        );
        IF v_main_net IS NOT NULL THEN
          RETURN v_main_net;
        END IF;
        RETURN round(v_cand, 2);
      END IF;

      IF coalesce(p_gst_inr, 0) > 0.01 THEN
        RETURN NULL;
      END IF;

      v_match := nullif(btrim(p_payload->>'match_key'), '');
      IF v_match IS NULL THEN
        RETURN NULL;
      END IF;

      IF NOT (
        nullif(btrim(p_utr), '') IS NOT NULL
        OR v_notes LIKE '%base amount paid%'
        OR v_notes LIKE '%main/base%'
        OR v_notes LIKE '%deferred gst%'
        OR v_notes LIKE '%defers gst%'
        OR coalesce(p_payload->>'gross_inr', '') <> ''
        OR public.insurance_recon_normalize_extracted_payment(p_payload) IS NOT NULL
      ) THEN
        RETURN NULL;
      END IF;

      v_mail_do := public._insurance_recon_effective_mail_do(v_match);
      v_claim := public.normalize_insurance_claim_no(
        nullif(split_part(v_match, '|', 2), '')
      );

      v_synth := public.insurance_recon_synthetic_extract_for_excluded_payment_advisory(
        coalesce(p_payload, '{}'::jsonb) || jsonb_build_object('match_key', v_match),
        p_tds_inr,
        p_utr,
        p_gmail_references,
        p_evidence_type
      );
      IF v_synth IS NULL THEN
        RETURN NULL;
      END IF;

      v_xp := public.insurance_recon_derive_mailbox_extract_semantics(
        v_synth,
        p_evidence_type,
        p_gmail_references,
        v_mail_do,
        v_claim
      );
      v_main_net := nullif(btrim(v_xp->>'main_inr'), '')::numeric;
      IF v_main_net IS NOT NULL AND v_main_net > 0.01 THEN
        IF coalesce(v_xp->>'engine_semantics_rule', '') LIKE '%main_net_of_tds%' THEN
          RETURN round(v_main_net, 2);
        END IF;
        RETURN public.insurance_recon_finalize_main_component_inr(
          v_match,
          v_main_net,
          coalesce(nullif(p_net_inr, 0), nullif(btrim(v_xp->>'base_amount_paid_labeled_raw'), '')::numeric),
          p_net_advised_inr,
          p_tds_inr,
          p_gst_inr,
          p_evidence_type,
          p_payment_notes,
          p_gmail_references
        );
      END IF;

      RETURN NULL;
    ELSIF v_comp = 'TDS' THEN
      IF coalesce(p_tds_inr, 0) > 0.01 THEN
        RETURN round(p_tds_inr, 2);
      END IF;
      RETURN NULL;
    ELSIF v_comp = 'GST' THEN
      RETURN NULL;
    END IF;
    RETURN NULL;
  END IF;

  IF p_event_type IN ('mailbox_evidence', 'exception') THEN
    v_xp := public.insurance_recon_derive_mailbox_extract_semantics(
      public.insurance_recon_normalize_extracted_payment(p_payload),
      p_evidence_type,
      p_gmail_references,
      NULL
    );
    IF v_xp IS NULL THEN
      RETURN NULL;
    END IF;
    IF v_comp = 'MAIN' THEN
      IF nullif(btrim(v_xp->>'main_inr'), '')::numeric > 0.01 THEN
        RETURN round((v_xp->>'main_inr')::numeric, 2);
      END IF;
    ELSIF v_comp = 'TDS' THEN
      IF nullif(btrim(v_xp->>'tds_inr'), '')::numeric > 0.01 THEN
        RETURN round((v_xp->>'tds_inr')::numeric, 2);
      END IF;
    ELSIF v_comp = 'GST' THEN
      RETURN public.insurance_recon_extracted_gst_effective_inr(v_xp);
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_event_partial_component_inr(text, text, boolean, text, numeric, numeric, numeric, numeric, text, text, text, jsonb, text, text, boolean) IS
  'Per-event partial MAIN/TDS incl. synthetic extract for excluded payment_advisory (DBL-0202).';

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_excluded_partial_capture_backfill(
  p_limit integer DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
  v_gained integer := 0;
  v_before numeric;
  v_after numeric;
  v_samples jsonb := '[]'::jsonb;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_key IN
    SELECT DISTINCT e.match_key
    FROM public.insurance_recon_events e
    WHERE e.match_key IS NOT NULL
      AND e.effective_status = 'active'
      AND e.event_type = 'payment_advisory'
      AND coalesce(e.excluded_from_post, false)
      AND nullif(btrim(e.utr), '') IS NOT NULL
      AND coalesce(e.tds_inr, 0) > 0.01
      AND coalesce(e.net_inr, 0) <= 0.01
      AND lower(btrim(coalesce(e.evidence_type, ''))) NOT IN ('batch control', 'bank advice only')
    ORDER BY e.match_key
    LIMIT greatest(p_limit, 1)
  LOOP
    v_before := coalesce(public.sum_insurance_recon_effective_component(v_key, 'MAIN'), 0);
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_after := coalesce(public.sum_insurance_recon_effective_component(v_key, 'MAIN'), 0);
    v_n := v_n + 1;
    IF v_after > v_before + 0.01 THEN
      v_gained := v_gained + 1;
      IF jsonb_array_length(v_samples) < 8 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'match_key', v_key,
          'effective_main_before', v_before,
          'effective_main_after', v_after
        ));
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_excluded_partial_capture_revision(),
    'match_keys_refreshed', v_n,
    'keys_gained_effective_main', v_gained,
    'samples', v_samples
  );
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_insurance_recon_excluded_partial_capture_backfill(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_insurance_recon_excluded_partial_capture_backfill(integer) TO authenticated, service_role;

SELECT public.refresh_insurance_recon_excluded_partial_capture_backfill(600) AS dbl_0202_backfill_report;