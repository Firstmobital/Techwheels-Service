-- DBL-0181: Cumulative partial payment reconciliation (all insurers).
-- Component-scoped validation: deferred/unknown GST or legacy exclusion must not zero MAIN/TDS.
-- Engine interprets insurer source facts; Dot capture unchanged.

CREATE OR REPLACE FUNCTION public.insurance_recon_cumulative_partial_payment_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261210-dbl-0181';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_cumulative_partial_payment_active()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT true;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(
  p_extracted jsonb,
  p_evidence_type text DEFAULT NULL,
  p_gmail text DEFAULT NULL,
  p_mail_do_inr numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_out jsonb;
  v_main numeric;
  v_tds numeric;
  v_base numeric;
  v_def numeric;
  v_gst_pay numeric;
  v_status text;
  v_mail_do numeric;
BEGIN
  IF p_extracted IS NULL THEN
    RETURN NULL;
  END IF;

  v_out := p_extracted;
  v_main := nullif(btrim(v_out->>'main_inr'), '')::numeric;
  v_tds := nullif(btrim(v_out->>'tds_inr'), '')::numeric;
  v_gst_pay := nullif(btrim(v_out->>'gst_payment_inr'), '')::numeric;
  v_def := coalesce(
    nullif(btrim(v_out->>'deferred_gst_liability_inr'), '')::numeric,
    nullif(btrim(v_out->>'deferred_gst_raw'), '')::numeric
  );
  v_status := lower(btrim(coalesce(v_out->>'gst_payment_status', '')));
  v_mail_do := p_mail_do_inr;

  IF v_main IS NOT NULL AND v_main > 0.01 THEN
  ELSIF nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '')::numeric IS NOT NULL
    AND v_def IS NOT NULL AND v_def > 0.01 THEN
    v_base := nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '')::numeric;
    IF v_mail_do IS NOT NULL AND v_mail_do > 0.01
      AND abs((v_base + v_def) - v_mail_do) <= 1.00 THEN
      v_main := v_base;
      v_out := v_out || jsonb_build_object(
        'main_inr', v_main,
        'deferred_gst_liability_inr', v_def,
        'gst_payment_status', coalesce(nullif(v_status, ''), 'deferred_liability_only'),
        'engine_semantics_rule', 'icici_base_plus_deferred_corroborates_mail_do'
      );
    ELSE
      RETURN v_out;
    END IF;
  ELSE
    RETURN v_out;
  END IF;

  IF v_tds IS NULL OR v_tds <= 0 THEN
    v_tds := nullif(btrim(v_out->>'tds_raw'), '')::numeric;
  END IF;
  IF v_tds IS NOT NULL AND v_tds > 0.01 THEN
    v_out := v_out || jsonb_build_object('tds_inr', v_tds);
  END IF;

  RETURN v_out;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(jsonb, text, text, numeric) IS
  'Engine-only canonical semantics from raw extracted_payment (+ mail DO corroboration). Does not mutate stored payload (DBL-0181).';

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
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_comp text := upper(btrim(p_component));
  v_notes text := lower(coalesce(p_payment_notes, '') || ' ' || coalesce(p_gmail_references, '') || ' ' || coalesce(p_evidence_type, ''));
  v_xp jsonb;
BEGIN
  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN NULL;
  END IF;

  IF p_event_type = 'payment_advisory' AND coalesce(p_excluded_from_post, false) THEN
    IF v_comp = 'MAIN' THEN
      IF coalesce(p_net_inr, 0) > 0.01
        AND coalesce(p_gst_inr, 0) <= 0.01
        AND (
          v_notes LIKE '%stated base%'
          OR v_notes LIKE '%base amount paid%'
          OR v_notes LIKE '%defers gst%'
          OR v_notes LIKE '%deferred gst%'
          OR coalesce(p_evidence_type, '') ILIKE '%stated base%'
        ) THEN
        RETURN round(coalesce(p_net_advised_inr, p_net_inr), 2);
      END IF;
      IF coalesce(p_net_inr, 0) > 0.01
        AND coalesce(p_gst_inr, 0) <= 0.01
        AND nullif(btrim(p_utr), '') IS NOT NULL
        AND NOT (v_notes LIKE '%not an exact verified main net%') THEN
        RETURN round(coalesce(p_net_advised_inr, p_net_inr), 2);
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
  'Per-event component amount for cumulative partial reconciliation (DBL-0181).';

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_partial_advisory_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH ev AS (
    SELECT
      e.id,
      e.event_type,
      e.excluded_from_post,
      e.evidence_type,
      e.net_inr,
      e.net_advised_inr,
      e.gst_inr,
      e.tds_inr,
      e.payment_component,
      e.gmail_references,
      e.payment_notes,
      e.payload,
      e.utr,
      e.payment_date,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr,
        e.net_inr,
        e.gst_inr,
        e.payment_component,
        e.payment_date
      ) AS fin_fp,
      public.insurance_recon_event_partial_component_inr(
        p_component,
        e.event_type,
        e.excluded_from_post,
        e.evidence_type,
        e.net_inr,
        e.net_advised_inr,
        e.gst_inr,
        e.tds_inr,
        e.payment_component,
        e.gmail_references,
        e.payment_notes,
        e.payload,
        e.utr,
        NULL,
        false
      ) AS comp_inr
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND e.event_type = 'payment_advisory'
      AND coalesce(e.excluded_from_post, false)
  ),
  positive AS (
    SELECT * FROM ev WHERE comp_inr IS NOT NULL AND comp_inr > 0.01
  ),
  deduped AS (
    SELECT p.*
    FROM positive p
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR p.fin_fp IS NULL
      OR p.id = (SELECT min(p2.id) FROM positive p2 WHERE p2.fin_fp IS NOT DISTINCT FROM p.fin_fp)
  )
  SELECT coalesce(sum(comp_inr), 0) FROM deduped;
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
      e.payload,
      e.evidence_type,
      e.gmail_references,
      public.insurance_recon_derive_mailbox_extract_semantics(
        public.insurance_recon_normalize_extracted_payment(e.payload),
        e.evidence_type,
        e.gmail_references,
        public._insurance_recon_effective_mail_do(p_match_key)
      ) AS xp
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
      x.payload,
      nullif(x.xp->>'main_inr', '')::numeric AS main_inr,
      nullif(x.xp->>'tds_inr', '')::numeric AS tds_inr,
      public.insurance_recon_extracted_gst_effective_inr(x.xp) AS gst_effective,
      public.insurance_recon_financial_duplicate_fingerprint(
        coalesce(public.insurance_recon_extracted_payment_utr(x.payload), x.utr),
        nullif(x.xp->>'main_inr', '')::numeric,
        public.insurance_recon_extracted_gst_effective_inr(x.xp),
        'MAIN',
        coalesce(public.insurance_recon_extracted_payment_date(x.payload), x.payment_date)
      ) AS fin_fp
    FROM extracted x
    WHERE x.xp IS NOT NULL
  ),
  advisory_fp AS (
    SELECT DISTINCT public.insurance_recon_financial_duplicate_fingerprint(
      e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
    ) AS fin_fp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type = 'payment_advisory'
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND NOT coalesce(e.excluded_from_post, false)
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
        AND public.insurance_recon_event_is_operational(a.source_event_id)
        AND coalesce(s.main_inr, 0) > 0.01
        AND abs(coalesce(a.net_inr, 0) - coalesce(s.main_inr, 0)) <= 0.01
        AND (
          public.insurance_recon_extracted_payment_utr(s.payload) IS NULL
          OR a.utr IS NULL
          OR upper(public.insurance_recon_extracted_payment_utr(s.payload)) = upper(btrim(a.utr))
        )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.insurance_recon_events a
      WHERE a.match_key = btrim(p_match_key)
        AND a.event_type = 'payment_advisory'
        AND a.effective_status = 'active'
        AND public.insurance_recon_event_is_operational(a.source_event_id)
        AND coalesce(a.excluded_from_post, false)
        AND coalesce(
          public.insurance_recon_event_partial_component_inr(
            'MAIN', a.event_type, a.excluded_from_post, a.evidence_type,
            a.net_inr, a.net_advised_inr, a.gst_inr, a.tds_inr, a.payment_component,
            a.gmail_references, a.payment_notes, a.payload, a.utr, NULL, false
          ),
          0
        ) > 0.01
        AND abs(
          public.insurance_recon_event_partial_component_inr(
            'MAIN', a.event_type, a.excluded_from_post, a.evidence_type,
            a.net_inr, a.net_advised_inr, a.gst_inr, a.tds_inr, a.payment_component,
            a.gmail_references, a.payment_notes, a.payload, a.utr, NULL, false
          ) - coalesce(s.main_inr, 0)
        ) <= 0.01
    )
    AND NOT (
      coalesce(s.tds_inr, 0) > 0.01
      AND EXISTS (
        SELECT 1
        FROM public.insurance_recon_events a
        WHERE a.match_key = btrim(p_match_key)
          AND a.event_type = 'payment_advisory'
          AND a.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(a.source_event_id)
          AND coalesce(a.tds_inr, 0) > 0.01
          AND (
            (
              NOT coalesce(a.excluded_from_post, false)
              AND public.insurance_recon_mailbox_extract_corroborates_advisory(s.id, a.id)
            )
            OR (
              coalesce(a.excluded_from_post, false)
              AND abs(coalesce(a.tds_inr, 0) - coalesce(s.tds_inr, 0)) <= 0.02
              AND (
                public.insurance_recon_extracted_payment_utr(s.payload) IS NULL
                OR a.utr IS NULL
                OR upper(public.insurance_recon_extracted_payment_utr(s.payload)) = upper(btrim(a.utr))
              )
            )
          )
      )
    )
    AND (
      NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR s.fin_fp IS NULL
      OR s.fin_fp NOT IN (SELECT fin_fp FROM advisory_fp WHERE fin_fp IS NOT NULL)
      OR s.id = (
        SELECT min(s2.id) FROM shaped s2
        WHERE s2.fin_fp IS NOT DISTINCT FROM s.fin_fp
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

COMMENT ON FUNCTION public.sum_insurance_recon_engine_extracted_component(text, text) IS
  'DBL-0179 engine extract + 0181 derive semantics and excluded-advisory dedup; 0179d TDS corroboration retained.';

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_effective_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH base AS (
    SELECT
      e.id, e.event_type, e.payment_component, e.net_inr, e.net_advised_inr, e.gst_inr, e.tds_inr,
      e.liability_amount_inr, e.do_amount_inr, e.excluded_from_post, e.source_event_id,
      e.gmail_references, e.payment_notes, e.payload, e.utr, e.evidence_type,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
      ) AS fin_fp,
      CASE WHEN public.insurance_recon_p2_classification_active_for_key(p_match_key) THEN
        public.insurance_recon_p2_infer_payment_component(
          e.payment_component, e.source_event_id, e.net_inr, e.gst_inr,
          e.gmail_references, e.payment_notes, e.payload
        )
      ELSE NULL END AS p2_inferred,
      public.insurance_recon_p5_split_rules_active_for_key(p_match_key) AS p5_on
    FROM public.insurance_recon_events e
    WHERE e.match_key = p_match_key
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND NOT (
        e.event_type = 'exception'
        OR e.event_type = 'mailbox_evidence'
        OR (e.event_type = 'payment_advisory' AND COALESCE(e.excluded_from_post, false))
      )
  ),
  deduped AS (
    SELECT b.* FROM base b
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR b.fin_fp IS NULL
      OR b.id = (SELECT min(b2.id) FROM base b2 WHERE b2.fin_fp = b.fin_fp)
  ),
  core AS (
    SELECT coalesce(sum(
      CASE p_component
        WHEN 'MAIN' THEN
          CASE
            WHEN deduped.event_type = 'insurance_do' THEN 0
            WHEN deduped.p2_inferred IS NOT NULL THEN
              public.insurance_recon_p2_event_main_inr(
                deduped.p2_inferred, deduped.net_inr, deduped.net_advised_inr, deduped.gst_inr, deduped.p5_on
              )
            WHEN deduped.payment_component = 'GST_ONLY' THEN 0
            WHEN deduped.payment_component = 'MAIN' THEN coalesce(deduped.net_advised_inr, deduped.net_inr)
            WHEN deduped.payment_component IS NULL AND deduped.event_type = 'payment_advisory'
              AND NOT (coalesce(deduped.gst_inr, 0) > 0.01
                AND abs(coalesce(deduped.net_inr, 0) - coalesce(deduped.gst_inr, 0)) <= 0.02)
              THEN coalesce(deduped.net_advised_inr, deduped.net_inr)
            ELSE 0
          END
        WHEN 'GST' THEN
          CASE
            WHEN deduped.event_type <> 'payment_advisory' THEN 0
            WHEN deduped.p2_inferred IS NOT NULL THEN
              public.insurance_recon_p2_event_gst_inr(
                deduped.p2_inferred, deduped.net_inr, deduped.gst_inr, deduped.payload
              )
            ELSE coalesce(deduped.gst_inr, 0)
          END
        WHEN 'TDS' THEN
          CASE WHEN deduped.event_type = 'insurance_do' THEN 0 ELSE coalesce(deduped.tds_inr, 0) END
        WHEN 'LIABILITY' THEN
          coalesce(deduped.liability_amount_inr, deduped.do_amount_inr,
            CASE WHEN deduped.event_type = 'insurance_do' THEN deduped.net_inr END)
        ELSE 0
      END
    ), 0) AS amt
    FROM deduped
  ),
  partial_postable AS (
    SELECT public.sum_insurance_recon_partial_advisory_component(p_match_key, p_component) AS amt
  ),
  engine_x AS (
    SELECT public.sum_insurance_recon_engine_extracted_component(p_match_key, p_component) AS amt
  )
  SELECT round(
    coalesce((SELECT amt FROM core), 0)
    + coalesce((SELECT amt FROM partial_postable), 0)
    + coalesce((SELECT amt FROM engine_x), 0),
    2
  );
$$;

COMMENT ON FUNCTION public.sum_insurance_recon_effective_component(text, text) IS
  'Cumulative effective component: postable advisories + partial excluded advisories (DBL-0181) + engine extract; deduped.';

-- Matcher: stamp revision on refresh (patch integrity in refresh would need full copy — lightweight trigger via claim_status update in backfill)

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_cumulative_partial_backfill(p_dry_run_sync boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
  v_gained_main integer := 0;
  v_card integer;
  v_before_main numeric;
  v_after_main numeric;
  v_sync jsonb;
  v_sync_eligible integer := 0;
  v_samples jsonb := '[]'::jsonb;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_key IN
    SELECT DISTINCT cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE cs.match_key IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM public.insurance_recon_events e
          WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
          AND (
            e.source_event_id ILIKE '%deferred-gst%'
            OR e.evidence_type ILIKE '%stated base%'
            OR e.email_subject ILIKE '%deferred GST%'
            OR e.payload::text ILIKE '%deferred_gst%'
          )
        )
        OR EXISTS (
          SELECT 1 FROM public.insurance_recon_events e
          WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
          AND e.event_type = 'payment_advisory'
          AND e.excluded_from_post AND coalesce(e.net_inr, 0) > 0.01
        )
      )
    ORDER BY 1
  LOOP
    v_before_main := coalesce(public.sum_insurance_recon_effective_component(v_key, 'MAIN'), 0);
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_after_main := coalesce(public.sum_insurance_recon_effective_component(v_key, 'MAIN'), 0);
    v_n := v_n + 1;

    UPDATE public.insurance_recon_claim_status cs
    SET integrity_flags = coalesce(cs.integrity_flags, '{}'::jsonb) || jsonb_build_object(
      'cumulative_partial_payment_revision', public.insurance_recon_cumulative_partial_payment_revision()
    )
    WHERE cs.match_key = v_key;

    IF v_before_main < 0.01 AND v_after_main > 0.01 THEN
      v_gained_main := v_gained_main + 1;
      IF jsonb_array_length(v_samples) < 20 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'match_key', v_key,
          'effective_main', v_after_main,
          'effective_tds', public.sum_insurance_recon_effective_component(v_key, 'TDS'),
          'has_validated', public.bodyshop_recon_has_validated_payment_advice(v_key)
        ));
      END IF;
    END IF;

    SELECT cs.repair_card_id INTO v_card
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_key;

    IF p_dry_run_sync AND v_card IS NOT NULL AND public.bodyshop_recon_has_validated_payment_advice(v_key) THEN
      v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, true, false);
      IF coalesce(v_sync->>'outcome', '') IN ('eligible', 'processed', 'skipped')
        AND coalesce(jsonb_array_length(coalesce(v_sync->'lines_posted', '[]'::jsonb)), 0) >= 0 THEN
        IF coalesce(v_sync->>'outcome', '') = 'eligible' THEN
          v_sync_eligible := v_sync_eligible + 1;
        END IF;
      END IF;
    END IF;
  END LOOP;

  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  RETURN jsonb_build_object(
    'refreshed_keys', v_n,
    'keys_gained_main_component', v_gained_main,
    'dry_run_sync_eligible', v_sync_eligible,
    'dry_run_sync_ran', p_dry_run_sync,
    'auto_sync', 'skipped_for_refresh',
    'revision', public.insurance_recon_cumulative_partial_payment_revision(),
    'sample_gained_main', v_samples
  );
END;
$$;

REVOKE ALL ON FUNCTION public.insurance_recon_cumulative_partial_payment_revision() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_cumulative_partial_payment_revision() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(jsonb, text, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(jsonb, text, text, numeric) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.refresh_insurance_recon_cumulative_partial_backfill(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_insurance_recon_cumulative_partial_backfill(boolean) TO authenticated, service_role;

SELECT public.refresh_insurance_recon_cumulative_partial_backfill(true) AS dbl_0181_backfill_report;