-- DBL-0217: Identity invoice depth (source_facts + attachment_native_read), cross-email bridge
-- match_key inference, Tata AIG body_parsed settlement MAIN semantics, historical reprocess + NO_CARD classify.

CREATE OR REPLACE FUNCTION public.insurance_recon_identity_resolver_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261214-dbl-0217';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_mailbox_capture_semantics_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261214-dbl-0217';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_extract_invoice_from_payload(p_payload jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT nullif(btrim(coalesce(
    p_payload->>'invoice_number',
    p_payload->>'invoice_no',
    p_payload->>'invoice',
    p_payload->'extracted_payment'->>'invoice',
    p_payload->'extracted_payment'->>'invoice_no_raw',
    p_payload->'extracted_payment'->'source_facts'->>'invoice',
    p_payload->'extracted_payment'->'source_facts'->>'invoice_number',
    (
      SELECT nullif(btrim(elem->>'invoice_no'), '')
      FROM jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(p_payload->'extracted_payment'->'attachment_native_read') = 'array'
            THEN p_payload->'extracted_payment'->'attachment_native_read'
          ELSE '[]'::jsonb
        END
      ) elem
      WHERE nullif(btrim(elem->>'invoice_no'), '') IS NOT NULL
      LIMIT 1
    ),
    p_payload->'source_workbook'->>'bill_no'
  )), '');
$$;

COMMENT ON FUNCTION public.insurance_recon_extract_invoice_from_payload(jsonb) IS
  'DBL-0217: Unified invoice number from payload top-level, extracted_payment, source_facts, attachment_native_read.';

CREATE OR REPLACE FUNCTION public.insurance_recon_mailbox_invoice_for_vrn(p_reg_norm text)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT nullif(btrim(public.insurance_recon_extract_invoice_from_payload(e.payload)), '')
  FROM public.insurance_recon_events e
  WHERE e.effective_status = 'active'
    AND nullif(btrim(p_reg_norm), '') IS NOT NULL
    AND public._recon_reg_norm(e.vehicle) = p_reg_norm
    AND public.insurance_recon_extract_invoice_from_payload(e.payload) IS NOT NULL
  ORDER BY
    CASE e.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 ELSE 2 END,
    e.email_date_ist DESC NULLS LAST,
    e.ingested_at DESC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_resolve_match_identity(p_match_key text)
RETURNS TABLE(
  insurer text,
  claim_norm text,
  vehicle text,
  invoice text
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_key text := nullif(btrim(p_match_key), '');
  v_insurer text;
  v_claim_norm text;
  v_vehicle text;
  v_invoice text;
  v_reg_norm text;
BEGIN
  IF v_key IS NULL THEN
    RETURN;
  END IF;

  SELECT e.insurer INTO v_insurer
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key AND e.effective_status = 'active' AND nullif(btrim(e.insurer), '') IS NOT NULL
  ORDER BY CASE e.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 WHEN 'exception' THEN 2 ELSE 3 END,
    e.ingested_at DESC NULLS LAST
  LIMIT 1;

  SELECT coalesce(
    (SELECT e.claim_norm FROM public.insurance_recon_events e
     WHERE e.match_key = v_key AND e.effective_status = 'active' AND nullif(btrim(e.claim_norm), '') IS NOT NULL
     ORDER BY e.ingested_at DESC LIMIT 1),
    nullif(btrim(split_part(v_key, '|', 2)), '')
  ) INTO v_claim_norm;

  SELECT e.vehicle INTO v_vehicle
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key AND e.effective_status = 'active'
    AND nullif(btrim(e.vehicle), '') IS NOT NULL
    AND NOT public.insurance_recon_is_placeholder_vehicle_reg(e.vehicle)
  ORDER BY CASE e.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 ELSE 2 END,
    length(public._recon_reg_norm(e.vehicle)) DESC, e.ingested_at DESC
  LIMIT 1;

  SELECT nullif(btrim(public.insurance_recon_extract_invoice_from_payload(e.payload)), '') INTO v_invoice
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key AND e.effective_status = 'active'
    AND public.insurance_recon_extract_invoice_from_payload(e.payload) IS NOT NULL
  ORDER BY CASE e.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 ELSE 2 END,
    e.ingested_at DESC
  LIMIT 1;

  v_reg_norm := public.insurance_recon_reg_norm_for_card_link(v_vehicle);
  IF v_invoice IS NULL AND v_reg_norm <> '' THEN
    v_invoice := public.insurance_recon_mailbox_invoice_for_vrn(v_reg_norm);
  END IF;

  RETURN QUERY SELECT v_insurer, v_claim_norm, v_vehicle, v_invoice;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_try_infer_match_key_from_bridge(
  p_insurer text,
  p_vehicle text,
  p_payload jsonb
)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_inv text;
  v_reg text;
  v_card integer;
  v_key text;
  v_claim text;
  v_card_count integer;
BEGIN
  v_inv := public.insurance_recon_extract_invoice_from_payload(coalesce(p_payload, '{}'::jsonb));
  v_reg := public.insurance_recon_reg_norm_for_card_link(p_vehicle);
  IF v_inv IS NULL OR v_reg = '' THEN
    RETURN NULL;
  END IF;

  SELECT count(DISTINCT s.repair_card_id)::integer,
         min(s.repair_card_id)::integer
  INTO v_card_count, v_card
  FROM public.bodyshop_settlements s
  INNER JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
  WHERE upper(btrim(s.invoice_number)) = upper(btrim(v_inv))
    AND public._recon_reg_norm(c.reg_number) = v_reg
    AND public.insurance_recon_repair_card_identity_eligible(c.id);

  IF coalesce(v_card_count, 0) <> 1 OR v_card IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT cs.match_key INTO v_key
  FROM public.insurance_recon_claim_status cs
  WHERE cs.repair_card_id = v_card
    AND nullif(btrim(cs.match_key), '') IS NOT NULL
  ORDER BY public.bodyshop_recon_match_key_advice_richness(cs.match_key) DESC,
    cs.match_confidence DESC NULLS LAST,
    cs.updated_at DESC
  LIMIT 1;

  IF v_key IS NULL THEN
    SELECT e.match_key INTO v_key
    FROM public.insurance_recon_events e
    WHERE e.effective_status = 'active'
      AND nullif(btrim(e.match_key), '') IS NOT NULL
      AND public._recon_reg_norm(e.vehicle) = v_reg
      AND (
        p_insurer IS NULL OR p_insurer = ''
        OR public.insurance_recon_insurer_identity_compatible(
          p_insurer, e.insurer,
          (SELECT invoice_account FROM public.bodyshop_settlements WHERE repair_card_id = v_card ORDER BY updated_at DESC LIMIT 1)
        )
      )
    ORDER BY CASE WHEN e.event_type = 'payment_advisory' AND NOT coalesce(e.excluded_from_post, false) THEN 0 ELSE 1 END,
      e.ingested_at DESC
    LIMIT 1;
  END IF;

  IF v_key IS NULL THEN
    RETURN NULL;
  END IF;

  v_claim := nullif(btrim(split_part(v_key, '|', 2)), '');
  IF v_claim IS NOT NULL
    AND NOT public.insurance_recon_repair_card_claim_compatible(v_card, v_claim) THEN
    RETURN NULL;
  END IF;

  RETURN v_key;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_try_infer_match_key_from_bridge(text, text, jsonb) IS
  'DBL-0217: Infer match_key for dealer/cross emails via settlement invoice + VRN + richest linked insurer key.';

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
  v_sf jsonb;
  v_advised numeric;
  v_doc_kind text;
  v_released numeric;
  v_net_paid numeric;
  v_sf_tds numeric;
  v_liab_do numeric;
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

    v_sf := v_out->'source_facts';
    v_advised := nullif(btrim(v_sf->>'advised_amount_inr'), '')::numeric;
    v_doc_kind := lower(btrim(coalesce(v_sf->>'document_kind', '')));
    IF coalesce(v_advised, 0) > 0.01
      AND coalesce(v_main, 0) <= 0.01
      AND lower(btrim(coalesce(v_sf->>'source_role', ''))) = 'bank'
      AND v_doc_kind = ''
      AND nullif(btrim(p_claim_norm), '') IS NOT NULL
      AND (
        lower(btrim(coalesce(p_evidence_type, ''))) IN ('bank_only_advice', 'bank_advice')
        OR (v_sf ? 'cmp_reference')
        OR (v_sf ? 'e_cheque_no')
      )
    THEN
      RETURN v_out || jsonb_build_object(
        'main_inr', round(v_advised, 2),
        'engine_semantics_rule', 'sbi_cmp_bank_advised_single_claim',
        'gst_payment_status', coalesce(nullif(v_status, ''), 'unknown'),
        'mailbox_capture_semantics_revision', public.insurance_recon_mailbox_capture_semantics_revision()
      );
    END IF;

    v_net_paid := nullif(btrim(v_sf->>'net_paid_inr_as_printed'), '')::numeric;
    IF coalesce(v_net_paid, 0) <= 0.01 THEN
      v_net_paid := nullif(btrim(v_sf->>'payment_amount_inr_as_printed'), '')::numeric;
    END IF;
    v_sf_tds := nullif(btrim(v_sf->>'tds_inr_as_printed'), '')::numeric;
    v_liab_do := nullif(btrim(v_sf->>'liability_do_inr_as_printed'), '')::numeric;
    IF coalesce(v_net_paid, 0) > 0.01
      AND coalesce(v_main, 0) <= 0.01
      AND lower(coalesce(v_out->>'parse_status', '')) = 'body_parsed'
      AND lower(btrim(coalesce(p_evidence_type, ''))) = 'insurer_full_and_final_payment_advice'
      AND nullif(btrim(p_claim_norm), '') IS NOT NULL
      AND (v_sf ? 'payment_mode_reference_as_printed' OR v_sf ? 'insurer_payment_date_time_as_printed')
      AND (
        v_liab_do IS NULL
        OR p_mail_do_inr IS NULL
        OR p_mail_do_inr <= 0.01
        OR abs(v_liab_do - p_mail_do_inr) <= 1.50
      )
    THEN
      v_out := v_out || jsonb_build_object(
        'main_inr', round(v_net_paid, 2),
        'engine_semantics_rule', 'tata_aig_body_parsed_full_and_final_net_paid',
        'gst_payment_status', coalesce(nullif(v_status, ''), 'unknown'),
        'mailbox_capture_semantics_revision', public.insurance_recon_mailbox_capture_semantics_revision()
      );
      IF coalesce(v_sf_tds, 0) > 0.01 THEN
        v_out := v_out || jsonb_build_object('tds_inr', round(v_sf_tds, 2));
      END IF;
      RETURN v_out;
    END IF;

    RETURN v_out;
  ELSIF coalesce(nullif(btrim(v_out->>'released_as_printed'), '')::numeric, 0) > 0.01
    AND coalesce(v_main, 0) <= 0.01
    AND nullif(btrim(p_claim_norm), '') IS NOT NULL
    AND (v_out ? 'policy_no')
    AND lower(coalesce(v_out->>'parse_status', '')) = 'parsed'
    AND NOT (
      v_out ? 'source_facts'
      AND coalesce(nullif(btrim(v_out->'source_facts'->>'advised_amount_inr'), '')::numeric, 0) > 0.01
    )
  THEN
    v_released := nullif(btrim(v_out->>'released_as_printed'), '')::numeric;
    RETURN v_out || jsonb_build_object(
      'main_inr', round(v_released, 2),
      'engine_semantics_rule', 'lifekaplan_released_as_printed_single_claim',
      'gst_payment_status', coalesce(nullif(v_status, ''), 'unknown'),
      'mailbox_capture_semantics_revision', public.insurance_recon_mailbox_capture_semantics_revision()
    );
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
  'Mailbox semantics: NEFT, SBI CMP, Lifekaplan, Tata AIG body_parsed full-and-final (DBL-0217).';

-- ingest: infer match_key from invoice+VRN bridge when claim unknown (dealer / cross-email)
CREATE OR REPLACE FUNCTION public.ingest_insurance_recon_event(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_existing bigint;
  v_id bigint;
  v_event_type text;
  v_claim_raw text;
  v_claim_norm text;
  v_insurer text;
  v_match_key text;
  v_evidence text;
  v_source_event_id text;
  v_excluded boolean;
  v_payment_component text;
  v_email_date date;
  v_email_received_at timestamptz;
  v_email_precision text := 'unknown';
  v_supersedes bigint;
  v_component_inferred text;
  v_strict_infer boolean;
  v_canonical_ingest boolean;
  v_enrich jsonb;
  v_utr_enrich jsonb;
  v_extract_enrich jsonb;
  v_warn_missing_email_ts boolean := false;
  v_parsed record;
  v_payload_stored jsonb;
  v_vehicle text;
  v_bridged text;
BEGIN
  v_source_event_id := nullif(btrim(p_payload->>'source_event_id'), '');
  IF v_source_event_id IS NULL THEN
    RAISE EXCEPTION 'source_event_id is required' USING ERRCODE = '23514';
  END IF;

  SELECT id INTO v_existing
  FROM public.insurance_recon_events
  WHERE source_event_id = v_source_event_id;

  IF v_existing IS NOT NULL THEN
    v_enrich := public.insurance_recon_try_enrich_event_email_received(v_existing, p_payload);
    v_utr_enrich := public.insurance_recon_try_enrich_event_payment_reference(v_existing, p_payload);
    v_extract_enrich := public.insurance_recon_try_enrich_event_extracted_payment(v_existing, p_payload);
    RETURN jsonb_build_object(
      'status', 'duplicate',
      'event_id', v_existing,
      'source_event_id', v_source_event_id,
      'email_metadata_enrich', v_enrich,
      'payment_reference_enrich', v_utr_enrich,
      'extracted_payment_enrich', v_extract_enrich,
      'readback', public.verify_insurance_recon_ingest_readback(v_existing)
    );
  END IF;

  v_strict_infer := public.insurance_recon_strict_payment_component_ingest_enabled();
  v_canonical_ingest := public.insurance_recon_match_key_canonical_ingest_enabled();

  v_event_type := lower(btrim(COALESCE(p_payload->>'event_type', 'payment_advisory')));
  IF v_event_type NOT IN ('payment_advisory', 'insurance_do', 'exception', 'mailbox_evidence') THEN
    RAISE EXCEPTION 'invalid event_type' USING ERRCODE = '23514';
  END IF;

  IF v_event_type = 'mailbox_evidence' THEN
    PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
  END IF;

  v_insurer := nullif(btrim(p_payload->>'insurer'), '');
  v_claim_raw := nullif(btrim(p_payload->>'claim_raw'), '');
  IF v_claim_raw IS NULL THEN
    v_claim_raw := nullif(btrim(p_payload->>'claim_number'), '');
  END IF;
  v_claim_norm := public.normalize_insurance_claim_no(
    COALESCE(nullif(btrim(p_payload->>'claim_norm'), ''), v_claim_raw)
  );

  IF v_canonical_ingest AND v_insurer IS NOT NULL AND v_claim_norm IS NOT NULL THEN
    v_match_key := public.insurance_recon_build_match_key(v_insurer, v_claim_norm);
  ELSE
    v_match_key := nullif(btrim(p_payload->>'match_key'), '');
    IF v_match_key IS NULL AND v_insurer IS NOT NULL AND v_claim_norm IS NOT NULL THEN
      v_match_key := v_insurer || '|' || v_claim_norm;
    END IF;
  END IF;

  v_vehicle := nullif(btrim(p_payload->>'vehicle'), '');
  IF v_match_key IS NULL AND v_vehicle IS NOT NULL THEN
    v_bridged := public.insurance_recon_try_infer_match_key_from_bridge(v_insurer, v_vehicle, p_payload);
    IF v_bridged IS NOT NULL THEN
      v_match_key := v_bridged;
      IF v_claim_norm IS NULL THEN
        v_claim_norm := nullif(btrim(split_part(v_bridged, '|', 2)), '');
        v_claim_raw := coalesce(v_claim_raw, v_claim_norm);
      END IF;
      IF v_insurer IS NULL THEN
        v_insurer := nullif(btrim(split_part(v_bridged, '|', 1)), '');
      END IF;
    END IF;
  END IF;

  v_evidence := nullif(btrim(COALESCE(p_payload->>'evidence_type', p_payload->>'source_type')), '');
  v_excluded := public._insurance_recon_infer_excluded(
    v_evidence, p_payload->>'source_type', v_event_type, v_claim_norm
  );
  IF v_event_type = 'mailbox_evidence' THEN
    v_excluded := true;
  END IF;
  IF p_payload ? 'excluded_from_post' AND jsonb_typeof(p_payload->'excluded_from_post') = 'boolean' THEN
    v_excluded := (p_payload->>'excluded_from_post')::boolean;
    IF v_event_type = 'mailbox_evidence' THEN
      v_excluded := true;
    END IF;
  END IF;

  SELECT * INTO v_parsed FROM public.insurance_recon_parse_email_received(p_payload) LIMIT 1;
  v_email_received_at := v_parsed.received_at;
  v_email_precision := COALESCE(v_parsed.received_precision, 'unknown');

  v_email_date := COALESCE(
    public.insurance_recon_sync_email_date_columns(v_email_received_at, v_email_precision),
    (nullif(p_payload->>'source_email_date', ''))::date,
    (nullif(p_payload->>'email_date_ist', ''))::date
  );
  IF v_email_date IS NOT NULL AND v_email_received_at IS NULL THEN
    v_email_received_at := (to_char(v_email_date, 'YYYY-MM-DD') || ' 12:00:00')::timestamp AT TIME ZONE 'Asia/Kolkata';
    v_email_precision := 'date_only';
  END IF;

  IF v_email_date IS NOT NULL AND v_email_date > (current_date + 1) THEN
    RAISE EXCEPTION 'source email date cannot be in the future' USING ERRCODE = '23514';
  END IF;
  IF v_email_received_at IS NOT NULL AND v_email_received_at > (now() + interval '36 hours') THEN
    RAISE EXCEPTION 'source email received timestamp cannot be in the future' USING ERRCODE = '23514';
  END IF;

  v_payment_component := nullif(btrim(p_payload->>'payment_component'), '');
  IF v_strict_infer AND v_event_type NOT IN ('mailbox_evidence') THEN
    v_component_inferred := public.insurance_recon_infer_payment_component(
      v_event_type,
      (nullif(p_payload->>'net_inr', ''))::numeric,
      (nullif(p_payload->>'gst_inr', ''))::numeric,
      v_excluded
    );
    IF v_payment_component IS NULL THEN
      v_payment_component := v_component_inferred;
    END IF;
  END IF;

  v_supersedes := (nullif(p_payload->>'supersedes_event_id', ''))::bigint;

  IF v_event_type IN ('payment_advisory', 'insurance_do')
    AND NOT v_excluded
    AND v_email_received_at IS NULL
    AND public.insurance_recon_event_is_operational(v_source_event_id) THEN
    v_warn_missing_email_ts := true;
  END IF;

  v_payload_stored := COALESCE(p_payload, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'match_key', v_match_key,
    'claim_norm', v_claim_norm,
    'match_key_bridge_inferred', (v_bridged IS NOT NULL)
  ));

  INSERT INTO public.insurance_recon_events (
    batch_id, source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, vehicle, insured_name,
    payment_date, email_date_ist, net_inr, gross_inr, gst_inr, tds_inr, other_deductions_inr,
    do_amount_inr, utr, evidence_type, source_type, payment_notes, excluded_from_post,
    gmail_references, email_subject, source_attachment, exception_category, exception_detail, payload,
    payment_component, liability_amount_inr, gross_advised_inr, net_advised_inr,
    source_email_date, idempotency_key, supersedes_event_id,
    source_email_received_at, email_received_precision
  ) VALUES (
    (nullif(p_payload->>'batch_id', ''))::bigint,
    v_source_event_id,
    COALESCE(nullif(btrim(p_payload->>'source_system'), ''), 'chatgpt_dot'),
    COALESCE((p_payload->>'schema_version')::smallint, 2),
    v_event_type,
    COALESCE((nullif(p_payload->>'ingested_at', ''))::timestamptz, now()),
    v_insurer, v_claim_raw, v_claim_norm, v_match_key,
    v_vehicle,
    nullif(btrim(p_payload->>'insured_name'), ''),
    (nullif(p_payload->>'payment_date', ''))::date,
    v_email_date,
    (nullif(p_payload->>'net_inr', ''))::numeric,
    (nullif(p_payload->>'gross_inr', ''))::numeric,
    (nullif(p_payload->>'gst_inr', ''))::numeric,
    (nullif(p_payload->>'tds_inr', ''))::numeric,
    (nullif(p_payload->>'other_deductions_inr', ''))::numeric,
    (nullif(p_payload->>'do_amount_inr', ''))::numeric,
    nullif(btrim(p_payload->>'utr'), ''),
    v_evidence,
    nullif(btrim(p_payload->>'source_type'), ''),
    nullif(btrim(p_payload->>'payment_notes'), ''),
    v_excluded,
    nullif(btrim(p_payload->>'gmail_references'), ''),
    nullif(btrim(p_payload->>'email_subject'), ''),
    nullif(btrim(p_payload->>'source_attachment'), ''),
    nullif(btrim(p_payload->>'exception_category'), ''),
    nullif(btrim(p_payload->>'exception_detail'), ''),
    v_payload_stored,
    v_payment_component,
    (nullif(p_payload->>'liability_amount_inr', ''))::numeric,
    (nullif(p_payload->>'gross_advised_inr', ''))::numeric,
    (nullif(p_payload->>'net_advised_inr', ''))::numeric,
    v_email_date,
    COALESCE(nullif(btrim(p_payload->>'idempotency_key'), ''), v_source_event_id),
    v_supersedes,
    v_email_received_at,
    v_email_precision
  )
  RETURNING id INTO v_id;

  IF v_supersedes IS NOT NULL THEN
    UPDATE public.insurance_recon_events
    SET effective_status = 'superseded', record_version = record_version + 1
    WHERE id = v_supersedes AND effective_status = 'active';
  END IF;

  IF v_match_key IS NOT NULL THEN
    INSERT INTO public.insurance_recon_claim_status (match_key, last_event_at, updated_at)
    VALUES (v_match_key, now(), now())
    ON CONFLICT (match_key) DO UPDATE
    SET last_event_at = GREATEST(insurance_recon_claim_status.last_event_at, EXCLUDED.last_event_at),
        updated_at = now();
    PERFORM public.refresh_insurance_recon_match(v_match_key);
  END IF;

  RETURN jsonb_build_object(
    'status', 'created',
    'event_id', v_id,
    'source_event_id', v_source_event_id,
    'match_key', v_match_key,
    'match_key_bridge_inferred', (v_bridged IS NOT NULL),
    'excluded_from_post', v_excluded,
    'payment_component', v_payment_component,
    'source_email_received_at', v_email_received_at,
    'email_received_precision', v_email_precision,
    'warn_missing_email_received', v_warn_missing_email_ts,
    'readback', public.verify_insurance_recon_ingest_readback(v_id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_classify_nocard_reason(p_match_key text)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_key text := nullif(btrim(p_match_key), '');
  v_card integer;
  v_inv text;
  v_vehicle text;
  v_claim text;
BEGIN
  IF v_key IS NULL THEN
    RETURN 'invalid_key';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.insurance_recon_events e
    WHERE e.match_key = v_key AND e.effective_status = 'active'
  ) THEN
    RETURN 'no_active_events';
  END IF;

  SELECT i.invoice, i.vehicle, i.claim_norm
  INTO v_inv, v_vehicle, v_claim
  FROM public.insurance_recon_resolve_match_identity(v_key) i;

  IF v_inv IS NOT NULL AND v_vehicle IS NOT NULL THEN
    SELECT public.insurance_recon_match_repair_card_id(
      split_part(v_key, '|', 1), v_claim, v_vehicle, v_inv, NULL, 45, v_key
    ) INTO v_card;
    IF v_card IS NOT NULL THEN
      RETURN 'linkable_invoice_vrn_settlement';
    END IF;
  END IF;

  IF v_vehicle IS NULL OR btrim(v_vehicle) = '' THEN
    RETURN 'missing_vehicle';
  END IF;

  IF coalesce(public.sum_insurance_recon_effective_component(v_key, 'MAIN'), 0) > 0.01 THEN
    RETURN 'has_effective_main_needs_match_refresh';
  END IF;

  RETURN 'unresolved_needs_review';
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_bridge_backfill_null_match_keys(p_limit integer DEFAULT 5000, p_dry_run boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_rec record;
  v_bridged text;
  v_n integer := 0;
  v_updated integer := 0;
  v_claim text;
  v_insurer text;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_rec IN
    SELECT e.id, e.insurer, e.vehicle, e.payload
    FROM public.insurance_recon_events e
    WHERE e.effective_status = 'active'
      AND nullif(btrim(e.match_key), '') IS NULL
      AND nullif(btrim(e.vehicle), '') IS NOT NULL
      AND public.insurance_recon_extract_invoice_from_payload(e.payload) IS NOT NULL
    ORDER BY e.ingested_at
    LIMIT greatest(coalesce(p_limit, 500), 1)
  LOOP
    v_n := v_n + 1;
    v_bridged := public.insurance_recon_try_infer_match_key_from_bridge(
      v_rec.insurer, v_rec.vehicle, v_rec.payload
    );
    IF v_bridged IS NULL THEN
      CONTINUE;
    END IF;

    v_claim := nullif(btrim(split_part(v_bridged, '|', 2)), '');
    v_insurer := nullif(btrim(split_part(v_bridged, '|', 1)), '');

    IF NOT p_dry_run THEN
      UPDATE public.insurance_recon_events
      SET match_key = v_bridged,
          claim_norm = coalesce(claim_norm, v_claim),
          claim_raw = coalesce(claim_raw, v_claim),
          insurer = coalesce(insurer, v_insurer),
          payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object(
            'match_key', v_bridged,
            'claim_norm', v_claim,
            'match_key_bridge_inferred', true
          )
      WHERE id = v_rec.id;
      INSERT INTO public.insurance_recon_claim_status (match_key, last_event_at, updated_at)
      VALUES (v_bridged, now(), now())
      ON CONFLICT (match_key) DO UPDATE SET updated_at = now();
      PERFORM public.refresh_insurance_recon_match(v_bridged);
    END IF;
    v_updated := v_updated + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'scanned', v_n,
    'bridge_updated', v_updated,
    'dry_run', p_dry_run,
    'identity_revision', public.insurance_recon_identity_resolver_revision()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_reprocess_audit_corrections(
  p_dry_run boolean DEFAULT true,
  p_enqueue_sync boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_bridge jsonb;
  v_key text;
  v_refresh_n integer := 0;
  v_linked_n integer := 0;
  v_alt_n integer := 0;
  v_nocard_before integer;
  v_nocard_after integer;
  v_tp_main_before numeric;
  v_tp_main_after numeric;
  v_card integer;
  v_prior text;
  v_rec record;
  v_samples jsonb := '[]'::jsonb;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  SELECT count(*) INTO v_nocard_before
  FROM public.insurance_recon_claim_status cs WHERE cs.action_code = 'NO_CARD';

  v_tp_main_before := coalesce(public.sum_insurance_recon_effective_component('Tata AIG|TP20043762', 'MAIN'), 0);

  v_bridge := public.insurance_recon_bridge_backfill_null_match_keys(5000, p_dry_run);

  FOR v_key IN
    SELECT DISTINCT e.match_key
    FROM public.insurance_recon_events e
    WHERE e.effective_status = 'active'
      AND nullif(btrim(e.match_key), '') IS NOT NULL
      AND (
        e.payload->'extracted_payment'->'source_facts' ? 'invoice'
        OR e.payload->'extracted_payment'->'source_facts' ? 'invoice_number'
        OR jsonb_typeof(e.payload->'extracted_payment'->'attachment_native_read') = 'array'
        OR public.insurance_recon_extract_invoice_from_payload(e.payload) IS NOT NULL
      )
  LOOP
    IF NOT p_dry_run THEN
      PERFORM public.refresh_insurance_recon_match(v_key);
    END IF;
    v_refresh_n := v_refresh_n + 1;
  END LOOP;

  IF NOT p_dry_run THEN
    PERFORM public.refresh_insurance_recon_match_card_link_backfill();
    FOR v_key IN
      SELECT cs.match_key
      FROM public.insurance_recon_claim_status cs
      WHERE cs.action_code = 'NO_CARD'
    LOOP
      IF public.insurance_recon_classify_nocard_reason(v_key) IN (
        'linkable_invoice_vrn_settlement',
        'has_effective_main_needs_match_refresh'
      ) THEN
        PERFORM public.refresh_insurance_recon_match(v_key);
      END IF;
    END LOOP;
  END IF;

  FOR v_rec IN
    SELECT DISTINCT i.repair_card_id AS rid, c.claim_intimation_no AS prior_claim
    FROM public.bodyshop_claim_intimation_import_rows i
    INNER JOIN public.bodyshop_repair_cards c ON c.id = i.repair_card_id
    WHERE i.result_status = 'skipped_conflict'
      AND public.normalize_insurance_claim_no(i.ic_claim_number) IS DISTINCT FROM
          public.normalize_insurance_claim_no(c.claim_intimation_no)
      AND EXISTS (
        SELECT 1 FROM public.insurance_recon_events e
        WHERE e.claim_norm = public.normalize_insurance_claim_no(i.ic_claim_number)
          AND e.effective_status = 'active'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.insurance_recon_events e2
        WHERE e2.claim_norm = public.normalize_insurance_claim_no(c.claim_intimation_no)
          AND e2.effective_status = 'active'
      )
  LOOP
    IF NOT p_dry_run THEN
      PERFORM public.bodyshop_insurance_recon_refresh_match_keys_for_card(
        v_rec.rid, v_rec.prior_claim
      );
    END IF;
    v_alt_n := v_alt_n + 1;
  END LOOP;

  IF NOT p_dry_run THEN
    FOR v_card, v_key IN
      SELECT DISTINCT cs.repair_card_id, cs.match_key
      FROM public.insurance_recon_claim_status cs
      WHERE cs.repair_card_id IS NOT NULL
        AND cs.action_code <> 'NO_CARD'
        AND (
          cs.match_key = 'Tata AIG|TP20043762'
          OR public.insurance_recon_classify_nocard_reason(cs.match_key) = 'has_effective_main_needs_match_refresh'
          OR EXISTS (
            SELECT 1 FROM public.insurance_recon_events e
            WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
              AND coalesce(e.payload->>'match_key_bridge_inferred', 'false') = 'true'
          )
        )
    LOOP
      IF p_enqueue_sync THEN
        PERFORM public.insurance_recon_enqueue_deferred_card_sync(
          v_card, v_key, 'dbl_0217_reprocess_audit_corrections'
        );
      END IF;
      v_linked_n := v_linked_n + 1;
      IF jsonb_array_length(v_samples) < 30 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'repair_card_id', v_card, 'match_key', v_key
        ));
      END IF;
    END LOOP;
  END IF;

  SELECT count(*) INTO v_nocard_after
  FROM public.insurance_recon_claim_status cs WHERE cs.action_code = 'NO_CARD';

  v_tp_main_after := coalesce(public.sum_insurance_recon_effective_component('Tata AIG|TP20043762', 'MAIN'), 0);

  RETURN jsonb_build_object(
    'dry_run', p_dry_run,
    'bridge', v_bridge,
    'invoice_identity_keys_refreshed', v_refresh_n,
    'alt_identifier_cards_refreshed', v_alt_n,
    'nocard_before', v_nocard_before,
    'nocard_after', v_nocard_after,
    'tp20043762_main_before', v_tp_main_before,
    'tp20043762_main_after', v_tp_main_after,
    'deferred_sync_enqueued', CASE WHEN p_enqueue_sync AND NOT p_dry_run THEN v_linked_n ELSE 0 END,
    'samples', v_samples,
    'identity_revision', public.insurance_recon_identity_resolver_revision(),
    'semantics_revision', public.insurance_recon_mailbox_capture_semantics_revision()
  );
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_reprocess_audit_corrections(boolean, boolean) IS
  'DBL-0217: Historical bridge + matcher refresh + alt-id card refresh; optional deferred sync (DBL-0204).';

-- Engine extract must pass claim_norm (5-arg semantics) for Tata body_parsed and other claim-bound rules.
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
        public._insurance_recon_effective_mail_do(p_match_key),
        coalesce(
          nullif(btrim(e.claim_norm), ''),
          nullif(btrim(split_part(p_match_key, '|', 2)), '')
        )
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
      AND CASE p_component
        WHEN 'MAIN' THEN coalesce(nullif(x.xp->>'main_inr', '')::numeric, 0) > 0.01
        WHEN 'TDS' THEN coalesce(nullif(x.xp->>'tds_inr', '')::numeric, 0) > 0.01
        WHEN 'GST' THEN public.insurance_recon_extracted_gst_effective_inr(x.xp) IS NOT NULL
        ELSE true
      END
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
          WHEN 'bajaj_workbook_payment_lines' THEN 0
          WHEN 'bank_payee_source_report_rows' THEN 2
          WHEN 'tata_aig_body_parsed_full_and_final_net_paid' THEN 1
          ELSE 1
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

COMMENT ON FUNCTION public.sum_insurance_recon_engine_extracted_component(text, text) IS
  'DBL-0217: engine extract passes claim_norm into mailbox semantics (Tata body_parsed, NEFT, etc.).';

GRANT EXECUTE ON FUNCTION public.insurance_recon_extract_invoice_from_payload(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_try_infer_match_key_from_bridge(text, text, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_classify_nocard_reason(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_bridge_backfill_null_match_keys(integer, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_reprocess_audit_corrections(boolean, boolean) TO service_role;