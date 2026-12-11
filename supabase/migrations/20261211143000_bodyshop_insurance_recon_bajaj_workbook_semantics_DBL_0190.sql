-- DBL-0190: Derive MAIN/TDS/deferred GST from Bajaj payment-detail rows and bank payee source_report_rows
-- so mailbox_evidence ingest auto-qualifies for validated advice without manual payment_advisory rows.

CREATE OR REPLACE FUNCTION public._insurance_recon_parse_amount_text(p_text text)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT nullif(regexp_replace(btrim(coalesce(p_text, '')), '[^0-9.\-]', '', 'g'), '')::numeric;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(
  p_extracted jsonb,
  p_evidence_type text DEFAULT NULL,
  p_gmail text DEFAULT NULL,
  p_mail_do_inr numeric DEFAULT NULL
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
    FROM jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(v_out->'source_report_rows') = 'array' THEN v_out->'source_report_rows'
        ELSE '[]'::jsonb
      END
    ) AS row;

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

COMMENT ON FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(jsonb, text, text, numeric) IS
  'Engine-only: ICICI base+deferred corroboration; Bajaj workbook rows[]; bank payee source_report_rows (DBL-0190).';

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_workbook_mailbox_population()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
BEGIN
  FOR v_key IN
    SELECT DISTINCT e.match_key
    FROM public.insurance_recon_events e
    WHERE nullif(btrim(e.match_key), '') IS NOT NULL
      AND e.event_type = 'mailbox_evidence'
      AND e.effective_status = 'active'
      AND public.insurance_recon_normalize_extracted_payment(e.payload) IS NOT NULL
      AND (
        jsonb_array_length(COALESCE(public.insurance_recon_normalize_extracted_payment(e.payload)->'rows', '[]'::jsonb)) > 0
        OR jsonb_array_length(
          COALESCE(public.insurance_recon_normalize_extracted_payment(e.payload)->'source_report_rows', '[]'::jsonb)
        ) > 0
      )
    ORDER BY 1
  LOOP
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('keys_refreshed', v_n, 'revision', '20261211-dbl-0190');
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_insurance_recon_workbook_mailbox_population() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_insurance_recon_workbook_mailbox_population() TO service_role;