-- DBL-0194: Validated claim-specific net payment recognition from mailbox source_facts
-- (insurer NEFT / payment instruction). Engine-only; Dot payloads and event rows unchanged.

CREATE OR REPLACE FUNCTION public.insurance_recon_validated_net_payment_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261211-dbl-0194';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_validated_net_payment_active()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT true;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_derive_validated_net_from_source_facts(
  p_extracted jsonb,
  p_claim_norm text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_out jsonb;
  v_sf jsonb;
  v_kind text;
  v_total numeric;
  v_row_sum numeric;
  v_claim text;
  v_distinct_claims integer;
  v_target_claim text;
BEGIN
  IF NOT public.insurance_recon_validated_net_payment_active() THEN
    RETURN NULL;
  END IF;
  IF p_extracted IS NULL OR NOT (p_extracted ? 'source_facts') THEN
    RETURN NULL;
  END IF;

  v_out := p_extracted;
  v_sf := v_out->'source_facts';
  IF v_sf IS NULL OR jsonb_typeof(v_sf) <> 'object' THEN
    RETURN NULL;
  END IF;

  v_kind := lower(btrim(coalesce(v_sf->>'document_kind', '')));
  IF v_kind = '' THEN
    RETURN NULL;
  END IF;
  IF v_kind NOT LIKE '%neft%'
    AND v_kind NOT LIKE '%payment%instruction%'
    AND v_kind NOT LIKE '%insurer%instruction%' THEN
    RETURN NULL;
  END IF;

  v_total := public._insurance_recon_parse_amount_text(v_sf->>'total_as_printed');
  IF coalesce(v_total, 0) <= 0.01 THEN
    RETURN NULL;
  END IF;

  IF jsonb_typeof(v_sf->'source_rows') <> 'array'
    OR jsonb_array_length(v_sf->'source_rows') < 1 THEN
    RETURN NULL;
  END IF;

  SELECT count(DISTINCT public.normalize_insurance_claim_no(nullif(btrim(row->>2), '')))
  INTO v_distinct_claims
  FROM jsonb_array_elements(v_sf->'source_rows') AS row
  WHERE jsonb_typeof(row) = 'array'
    AND jsonb_array_length(row) >= 4
    AND public._insurance_recon_parse_amount_text(row->>3) > 0.01
    AND nullif(btrim(row->>2), '') IS NOT NULL;

  IF coalesce(v_distinct_claims, 0) > 1 THEN
    RETURN NULL;
  END IF;

  v_target_claim := nullif(btrim(p_claim_norm), '');
  IF v_target_claim IS NULL THEN
    SELECT public.normalize_insurance_claim_no(nullif(btrim(row->>2), ''))
    INTO v_target_claim
    FROM jsonb_array_elements(v_sf->'source_rows') AS row
    WHERE jsonb_typeof(row) = 'array'
      AND jsonb_array_length(row) >= 4
      AND public._insurance_recon_parse_amount_text(row->>3) > 0.01
      AND nullif(btrim(row->>2), '') IS NOT NULL
    LIMIT 1;
  ELSE
    v_target_claim := public.normalize_insurance_claim_no(v_target_claim);
  END IF;

  IF v_target_claim IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_sf->'source_rows') AS row
    WHERE jsonb_typeof(row) = 'array'
      AND jsonb_array_length(row) >= 4
      AND public.normalize_insurance_claim_no(nullif(btrim(row->>2), '')) = v_target_claim
  ) THEN
    RETURN NULL;
  END IF;

  SELECT round(coalesce(sum(public._insurance_recon_parse_amount_text(row->>3)), 0), 2)
  INTO v_row_sum
  FROM jsonb_array_elements(v_sf->'source_rows') AS row
  WHERE jsonb_typeof(row) = 'array' AND jsonb_array_length(row) >= 4;

  IF abs(coalesce(v_row_sum, 0) - v_total) > 1.50 THEN
    RETURN NULL;
  END IF;

  IF coalesce(v_total, 0) > 50000000 THEN
    RETURN NULL;
  END IF;

  RETURN v_out || jsonb_build_object(
    'main_inr', round(v_total, 2),
    'engine_semantics_rule', 'validated_claim_net_payment_instruction',
    'validated_net_payment_revision', public.insurance_recon_validated_net_payment_revision(),
    'gst_payment_status', coalesce(nullif(btrim(v_out->>'gst_payment_status'), ''), 'unknown')
  );
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_derive_validated_net_from_source_facts(jsonb, text) IS
  'Engine-only: claim-bound net from extracted_payment.source_facts (NEFT instruction). No GST/TDS fabrication (DBL-0194).';

CREATE OR REPLACE FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(
  p_extracted jsonb,
  p_evidence_type text DEFAULT NULL,
  p_gmail text DEFAULT NULL,
  p_mail_do_inr numeric DEFAULT NULL,
  p_claim_norm text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_out jsonb;
  v_main numeric;
  v_tds numeric;
  v_base numeric;
  v_def numeric;
  v_gst_paid numeric;
  v_status text;
  v_mail_do numeric;
  v_net jsonb;
BEGIN
  IF p_extracted IS NULL THEN
    RETURN NULL;
  END IF;

  v_out := p_extracted;
  v_main := nullif(btrim(v_out->>'main_inr'), '')::numeric;
  v_tds := nullif(btrim(v_out->>'tds_inr'), '')::numeric;
  v_def := coalesce(
    nullif(btrim(v_out->>'deferred_gst_liability_inr'), '')::numeric,
    nullif(btrim(v_out->>'deferred_gst_raw'), '')::numeric
  );
  v_status := lower(btrim(coalesce(v_out->>'gst_payment_status', '')));
  v_mail_do := p_mail_do_inr;

  IF v_main IS NOT NULL AND v_main > 0.01 THEN
    NULL;
  ELSIF jsonb_typeof(v_out->'rows') = 'array' AND jsonb_array_length(v_out->'rows') > 0 THEN
    SELECT
      round(coalesce(sum(public._insurance_recon_parse_amount_text(elem->>'payment_amount_printed')), 0), 2),
      round(coalesce(sum(public._insurance_recon_parse_amount_text(elem->>'tds_printed')), 0), 2),
      round(coalesce(sum(
        CASE
          WHEN coalesce(public._insurance_recon_parse_amount_text(elem->>'gst_paid_printed'), 0) <= 0.01 THEN
            coalesce(
              public._insurance_recon_parse_amount_text(elem->>'gst_hold_printed'),
              public._insurance_recon_parse_amount_text(elem->>'service_tax_gst_printed'),
              0
            )
          ELSE 0
        END
      ), 0), 2),
      round(coalesce(sum(public._insurance_recon_parse_amount_text(elem->>'gst_paid_printed')), 0), 2)
    INTO v_main, v_tds, v_def, v_gst_paid
    FROM jsonb_array_elements(v_out->'rows') AS elem;

    IF coalesce(v_main, 0) <= 0.01 THEN
      RETURN v_out;
    END IF;

    v_out := v_out || jsonb_build_object(
      'main_inr', v_main,
      'engine_semantics_rule', 'bajaj_workbook_payment_lines'
    );
    IF coalesce(v_tds, 0) > 0.01 THEN
      v_out := v_out || jsonb_build_object('tds_inr', v_tds);
    END IF;
    IF coalesce(v_gst_paid, 0) > 0.01 THEN
      v_out := v_out
        || jsonb_build_object('gst_payment_inr', v_gst_paid, 'gst_payment_status', 'paid');
    ELSIF coalesce(v_def, 0) > 0.01 THEN
      v_out := v_out || jsonb_build_object(
        'deferred_gst_liability_inr', v_def,
        'gst_payment_inr', 0,
        'gst_payment_status', coalesce(nullif(v_status, ''), 'deferred_liability_only')
      );
    END IF;
    RETURN v_out;
  ELSIF jsonb_typeof(v_out->'source_report_rows') = 'array'
    AND jsonb_array_length(v_out->'source_report_rows') > 0
    AND coalesce(jsonb_array_length(COALESCE(v_out->'rows', '[]'::jsonb)), 0) = 0 THEN
    SELECT
      round(coalesce(sum(
        CASE
          WHEN jsonb_typeof(row) = 'array' AND jsonb_array_length(row) >= 5
            THEN public._insurance_recon_parse_amount_text(row->>4)
          ELSE NULL
        END
      ), 0), 2),
      round(coalesce(sum(
        CASE
          WHEN jsonb_typeof(row) = 'array' AND jsonb_array_length(row) >= 5
            THEN public._insurance_recon_parse_amount_text(row->>3)
          ELSE NULL
        END
      ), 0), 2),
      round(coalesce(sum(
        CASE
          WHEN jsonb_typeof(row) = 'array' AND jsonb_array_length(row) >= 5
            THEN public._insurance_recon_parse_amount_text(row->>2)
          ELSE NULL
        END
      ), 0), 2)
    INTO v_main, v_tds, v_def
    FROM jsonb_array_elements(v_out->'source_report_rows') AS row;

    IF coalesce(v_main, 0) <= 0.01 THEN
      RETURN v_out;
    END IF;

    v_out := v_out || jsonb_build_object(
      'main_inr', v_main,
      'engine_semantics_rule', 'bank_payee_source_report_rows'
    );
    IF coalesce(v_tds, 0) > 0.01 THEN
      v_out := v_out || jsonb_build_object('tds_inr', v_tds);
    END IF;
    IF coalesce(v_def, 0) > 0.01 THEN
      v_out := v_out || jsonb_build_object(
        'deferred_gst_liability_inr', v_def,
        'gst_payment_inr', 0,
        'gst_payment_status', 'deferred_liability_only'
      );
    END IF;
    RETURN v_out;
  ELSIF v_out ? 'source_facts' THEN
    v_net := public.insurance_recon_derive_validated_net_from_source_facts(v_out, p_claim_norm);
    IF v_net IS NOT NULL AND nullif(btrim(v_net->>'main_inr'), '')::numeric > 0.01 THEN
      RETURN v_net;
    END IF;
    RETURN v_out;
  ELSIF nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '')::numeric IS NOT NULL
    AND v_def IS NOT NULL AND v_def > 0.01 THEN
    v_base := nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '')::numeric;
    IF v_mail_do IS NOT NULL AND v_mail_do > 0.01
      AND abs((v_base + v_def) - v_mail_do) <= 1.00 THEN
      v_main := v_base;
      v_out := v_out || jsonb_build_object(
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
    IF v_main IS NOT NULL AND v_main > v_tds + 0.01
      AND nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '') IS NOT NULL THEN
      v_main := round(v_main - v_tds, 2);
      v_out := v_out || jsonb_build_object(
        'main_inr', v_main,
        'engine_semantics_rule',
        coalesce(v_out->>'engine_semantics_rule', 'icici_base_plus_deferred_corroborates_mail_do') || ';main_net_of_tds_on_tranche'
      );
    ELSIF v_main IS NOT NULL AND v_main > 0.01 THEN
      v_out := v_out || jsonb_build_object('main_inr', v_main);
    END IF;
  ELSIF v_main IS NOT NULL AND v_main > 0.01 THEN
    v_out := v_out || jsonb_build_object('main_inr', v_main);
  END IF;

  RETURN v_out;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(jsonb, text, text, numeric, text) IS
  'Engine-only semantics incl. validated claim net from source_facts NEFT (DBL-0194).';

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
      nullif(btrim(split_part(btrim(p_match_key), '|', 2)), '') AS claim_norm,
      public.insurance_recon_derive_mailbox_extract_semantics(
        public.insurance_recon_normalize_extracted_payment(e.payload),
        e.evidence_type,
        e.gmail_references,
        public._insurance_recon_effective_mail_do(p_match_key),
        nullif(btrim(split_part(btrim(p_match_key), '|', 2)), '')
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
      x.xp AS xp_json,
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
    AND s.id = (
      SELECT s2.id
      FROM shaped s2
      WHERE s2.fin_fp IS NOT DISTINCT FROM s.fin_fp
      ORDER BY
        CASE coalesce(s2.xp_json->>'engine_semantics_rule', '')
          WHEN 'validated_claim_net_payment_instruction' THEN 0
          WHEN 'bajaj_workbook_payment_lines' THEN 1
          WHEN 'bank_payee_source_report_rows' THEN 3
          ELSE 2
        END,
        s2.id
      LIMIT 1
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

-- Stamp partial / validated-net authority when effective MAIN is engine net-only.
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
  v_engine_net_main numeric;
  v_out jsonb := coalesce(p_integrity, '{}'::jsonb);
  v_gst_unresolved boolean := false;
BEGIN
  v_eff_total := coalesce(p_eff_main, 0) + coalesce(p_eff_gst, 0);
  v_partial_main := CASE
    WHEN public.insurance_recon_cumulative_partial_payment_active() THEN
      coalesce(public.sum_insurance_recon_partial_advisory_component(btrim(p_match_key), 'MAIN'), 0)
    ELSE 0
  END;

  SELECT coalesce(sum(
    CASE
      WHEN coalesce(x.xp->>'engine_semantics_rule', '') = 'validated_claim_net_payment_instruction'
        THEN nullif(x.xp->>'main_inr', '')::numeric
      ELSE 0
    END
  ), 0)
  INTO v_engine_net_main
  FROM (
    SELECT public.insurance_recon_derive_mailbox_extract_semantics(
      public.insurance_recon_normalize_extracted_payment(e.payload),
      e.evidence_type,
      e.gmail_references,
      public._insurance_recon_effective_mail_do(p_match_key),
      nullif(btrim(split_part(btrim(p_match_key), '|', 2)), '')
    ) AS xp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type IN ('mailbox_evidence', 'exception')
      AND e.effective_status = 'active'
  ) x
  WHERE x.xp IS NOT NULL;

  IF public.insurance_recon_p2_classification_active_for_key(p_match_key) THEN
    v_compare_net := public.insurance_recon_advised_net_inr_for_integrity(p_match_key);

    IF coalesce(v_compare_net, 0) <= 0.01
      AND v_engine_net_main > 0.01
      AND abs(v_engine_net_main - coalesce(p_eff_main, 0)) <= 0.05
    THEN
      v_out := v_out || jsonb_build_object(
        'gst_integrity_mode', 'validated_net_payment_compare'
      );
      v_out := v_out - 'gst_double_count_risk';
      v_out := v_out - 'advised_total_mismatch_inr';
      v_out := v_out || jsonb_build_object(
        'validated_net_payment_authority', true,
        'validated_net_payment_revision', public.insurance_recon_validated_net_payment_revision()
      );
      v_out := v_out - 'partial_advisory_authority';
      v_out := v_out - 'p2_tranche_split';
    ELSIF abs(coalesce(v_compare_net, 0) - v_eff_total) > 0.05 THEN
      v_out := v_out || jsonb_build_object(
        'gst_double_count_risk', true,
        'advised_total_mismatch_inr', round(coalesce(v_compare_net, 0) - v_eff_total, 2),
        'gst_integrity_mode', 'p2_net_sum_compare'
      );
      v_out := v_out - 'partial_advisory_authority';
      v_out := v_out - 'p2_tranche_split';
      v_out := v_out - 'validated_net_payment_authority';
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
        v_out := v_out - 'validated_net_payment_authority';
        v_out := v_out - 'p2_tranche_split';
      ELSIF v_engine_net_main > 0.01 AND coalesce(p_eff_main, 0) > 0.01 THEN
        v_out := v_out || jsonb_build_object(
          'validated_net_payment_authority', true,
          'validated_net_payment_revision', public.insurance_recon_validated_net_payment_revision()
        );
        v_out := v_out - 'partial_advisory_authority';
        v_out := v_out - 'p2_tranche_split';
      ELSE
        v_out := v_out || jsonb_build_object('p2_tranche_split', true);
        v_out := v_out - 'partial_advisory_authority';
        v_out := v_out - 'validated_net_payment_authority';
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

GRANT EXECUTE ON FUNCTION public.insurance_recon_validated_net_payment_revision() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_validated_net_payment_active() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_derive_validated_net_from_source_facts(jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(jsonb, text, text, numeric, text) TO authenticated, service_role;