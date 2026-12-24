-- DBL-0274: Mailbox source_facts semantics (post-DBL-0179 regression) + matcher integrity.

BEGIN;


CREATE OR REPLACE FUNCTION public.insurance_recon_mailbox_capture_semantics_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261223-dbl-0274';
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_sf_num(p_sf jsonb, p_key text)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT nullif(btrim(p_sf ->> p_key), '')::numeric;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_match_has_mailbox_advice_money_facts(p_match_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND lower(btrim(coalesce(e.evidence_type, ''))) IN (
        'bank_payee_advice', 'bank_payment_advice', 'insurer_payment_advice', 'payment_advisory'
      )
      AND jsonb_typeof(e.payload #> '{extracted_payment,source_facts}') = 'object'
      AND (
        coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'claim_line_inr'), 0) > 0.01
        OR coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'remittance_amount_inr'), 0) > 0.01
        OR coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'net_printed_inr'), 0) > 0.01
        OR coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'net_paid_as_printed'), 0) > 0.01
        OR coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'payment_advised_inr'), 0) > 0.01
        OR coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'net_advised_inr'), 0) > 0.01
        OR coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'advised_inr'), 0) > 0.01
        OR coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'advised_amount_inr'), 0) > 0.01
        OR coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'settlement_amount_inr'), 0) > 0.01
        OR coalesce(public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts}', 'summary_net_printed_inr'), 0) > 0.01
        OR coalesce(
          public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts,attachment_row}', 'base_claim_printed_inr'),
          0
        ) > 0.01
        OR coalesce(
          public._insurance_recon_sf_num(e.payload #> '{extracted_payment,source_facts,body}', 'base_amount_stated_inr'),
          0
        ) > 0.01
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_apply_source_facts_semantics_dbl0274(
  p_extracted jsonb,
  p_evidence_type text,
  p_claim_norm text,
  p_gst_status text DEFAULT ''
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
  v_ev text;
  v_main numeric;
  v_gst numeric;
  v_tds numeric;
  v_def numeric;
  v_rule text;
  v_att jsonb;
  v_body jsonb;
  v_status text;
BEGIN
  IF p_extracted IS NULL OR NOT (p_extracted ? 'source_facts') THEN
    RETURN p_extracted;
  END IF;
  IF nullif(btrim(p_claim_norm), '') IS NULL THEN
    RETURN p_extracted;
  END IF;
  IF coalesce(nullif(btrim(p_extracted ->> 'main_inr'), '')::numeric, 0) > 0.01 THEN
    RETURN p_extracted;
  END IF;

  v_out := p_extracted;
  v_sf := v_out -> 'source_facts';
  IF jsonb_typeof(v_sf) <> 'object' THEN
    RETURN p_extracted;
  END IF;
  v_ev := lower(btrim(coalesce(p_evidence_type, '')));
  v_status := lower(btrim(coalesce(nullif(p_gst_status, ''), v_out ->> 'gst_payment_status', '')));
  v_main := NULL;
  v_gst := NULL;
  v_tds := NULL;
  v_def := NULL;
  v_rule := NULL;

  v_att := CASE WHEN jsonb_typeof(v_sf -> 'attachment_row') = 'object' THEN v_sf -> 'attachment_row' ELSE NULL END;
  v_body := CASE WHEN jsonb_typeof(v_sf -> 'body') = 'object' THEN v_sf -> 'body' ELSE NULL END;

  IF v_att IS NOT NULL THEN
    v_main := coalesce(
      public._insurance_recon_sf_num(v_att, 'base_claim_printed_inr'),
      public._insurance_recon_sf_num(v_att, 'base_amount_stated_inr'),
      public._insurance_recon_sf_num(v_sf, 'base_amount_as_advised_inr'),
      public._insurance_recon_sf_num(v_sf, 'email_advised_base_inr'),
      public._insurance_recon_sf_num(v_sf, 'advised_base_inr')
    );
    v_gst := coalesce(
      public._insurance_recon_sf_num(v_att, 'gst_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'gst_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'conditional_gst_inr'),
      public._insurance_recon_sf_num(v_sf, 'email_conditional_gst_inr')
    );
    v_tds := coalesce(
      public._insurance_recon_sf_num(v_att, 'tds_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'tds_printed_inr')
    );
    v_rule := 'dbl0274_attachment_row';
  ELSIF v_ev IN ('bank_payee_advice', 'bank_payment_advice') THEN
    v_tds := abs(coalesce(public._insurance_recon_sf_num(v_sf, 'tds_inr'), 0));
    v_main := coalesce(
      public._insurance_recon_sf_num(v_sf, 'remittance_amount_inr'),
      public._insurance_recon_sf_num(v_sf, 'printed_claim_row_amount_inr')
    );
    IF coalesce(v_main, 0) <= 0.01 AND coalesce(public._insurance_recon_sf_num(v_sf, 'claim_line_inr'), 0) > 0.01 THEN
      v_main := round(public._insurance_recon_sf_num(v_sf, 'claim_line_inr') - coalesce(v_tds, 0), 2);
    END IF;
    v_rule := 'dbl0274_bank_payee_source_facts';
  ELSIF v_ev = 'insurer_payment_advice' THEN
    v_main := coalesce(
      public._insurance_recon_sf_num(v_sf, 'net_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'summary_net_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'claim_table_net_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'bank_advice_reported_inr')
    );
    v_gst := public._insurance_recon_sf_num(v_sf, 'gst_printed_inr');
    v_tds := abs(coalesce(public._insurance_recon_sf_num(v_sf, 'tds_printed_inr'), 0));
    v_rule := 'dbl0274_insurer_payment_advice_facts';
  ELSE
    v_main := coalesce(
      public._insurance_recon_sf_num(v_sf, 'payment_advised_inr'),
      public._insurance_recon_sf_num(v_sf, 'net_advised_inr'),
      public._insurance_recon_sf_num(v_sf, 'net_paid_as_advised_inr'),
      public._insurance_recon_sf_num(v_sf, 'advised_net_inr'),
      public._insurance_recon_sf_num(v_sf, 'net_paid_as_printed'),
      public._insurance_recon_sf_num(v_sf, 'net_printed'),
      public._insurance_recon_sf_num(v_sf, 'net_inr'),
      public._insurance_recon_sf_num(v_sf, 'advised_inr'),
      public._insurance_recon_sf_num(v_sf, 'advised_amount_inr'),
      public._insurance_recon_sf_num(v_sf, 'settlement_amount_inr'),
      public._insurance_recon_sf_num(v_sf, 'amount_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'remittance_amount_inr'),
      public._insurance_recon_sf_num(v_sf, 'base_amount_as_advised_inr'),
      public._insurance_recon_sf_num(v_sf, 'approved_reported_inr')
    );
    v_gst := coalesce(
      public._insurance_recon_sf_num(v_sf, 'gst_reported_inr'),
      public._insurance_recon_sf_num(v_sf, 'gst_as_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'gst_inr'),
      public._insurance_recon_sf_num(v_sf, 'gst_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'total_gst_printed'),
      public._insurance_recon_sf_num(v_sf, 'conditional_gst_inr'),
      public._insurance_recon_sf_num(v_sf, 'email_conditional_gst_inr'),
      public._insurance_recon_sf_num(v_sf, 'contingent_gst_inr')
    );
    v_tds := abs(coalesce(
      public._insurance_recon_sf_num(v_sf, 'tds_reported_inr'),
      public._insurance_recon_sf_num(v_sf, 'tds_as_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'tds_inr'),
      public._insurance_recon_sf_num(v_sf, 'tds_printed_inr'),
      public._insurance_recon_sf_num(v_sf, 'printed_tds_inr'),
      0
    ));
    IF v_body IS NOT NULL AND coalesce(v_main, 0) <= 0.01 THEN
      v_main := public._insurance_recon_sf_num(v_body, 'base_amount_stated_inr');
    END IF;
    IF (v_sf ? 'gst_deferred_until_invoice_upload')
       OR coalesce(v_sf ->> 'attachment_exception', '') ILIKE '%legacy%' THEN
      v_def := coalesce(v_gst, public._insurance_recon_sf_num(v_sf, 'conditional_gst_inr'));
      IF coalesce(v_def, 0) > 0.01 THEN v_gst := NULL; END IF;
    END IF;
    v_rule := 'dbl0274_mailbox_payment_advisory_facts';
  END IF;

  IF coalesce(v_main, 0) <= 0.01 THEN
    RETURN p_extracted;
  END IF;

  v_out := v_out || jsonb_build_object(
    'main_inr', round(v_main, 2),
    'engine_semantics_rule', v_rule,
    'mailbox_capture_semantics_revision', public.insurance_recon_mailbox_capture_semantics_revision()
  );
  IF coalesce(v_tds, 0) > 0.01 THEN
    v_out := v_out || jsonb_build_object('tds_inr', round(v_tds, 2));
  END IF;
  IF coalesce(v_gst, 0) > 0.01 THEN
    v_out := v_out
      || jsonb_build_object('gst_payment_inr', round(v_gst, 2), 'gst_payment_status', 'paid');
  ELSIF coalesce(v_def, 0) > 0.01 THEN
    v_out := v_out || jsonb_build_object(
      'deferred_gst_liability_inr', round(v_def, 2),
      'gst_payment_inr', 0,
      'gst_payment_status', coalesce(nullif(v_status, ''), 'deferred_liability_only')
    );
  ELSIF v_status <> '' THEN
    v_out := v_out || jsonb_build_object('gst_payment_status', v_status);
  ELSE
    v_out := v_out || jsonb_build_object('gst_payment_status', 'unknown');
  END IF;
  RETURN v_out;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_apply_source_facts_semantics_dbl0274 IS
  'DBL-0274: Promote Dot mailbox source_facts (post-DBL-0179) to engine main_inr/gst/tds for auto-posting.';


CREATE OR REPLACE FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(p_extracted jsonb, p_evidence_type text DEFAULT NULL::text, p_gmail text DEFAULT NULL::text, p_mail_do_inr numeric DEFAULT NULL::numeric, p_claim_norm text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'public'
AS $function$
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
    v_advised := coalesce(
      nullif(btrim(v_sf->>'advised_amount_inr'), '')::numeric,
      nullif(btrim(v_sf->>'advised_inr'), '')::numeric,
      nullif(btrim(v_sf->>'settlement_amount_inr'), '')::numeric
    );
    v_doc_kind := lower(btrim(coalesce(v_sf->>'document_kind', '')));
    IF coalesce(v_advised, 0) > 0.01
      AND coalesce(v_main, 0) <= 0.01
      AND lower(btrim(coalesce(v_sf->>'source_role', ''))) = 'bank'
      AND v_doc_kind = ''
      AND nullif(btrim(p_claim_norm), '') IS NOT NULL
      AND (
        lower(btrim(coalesce(p_evidence_type, ''))) IN ('bank_only_advice', 'bank_advice', 'payment_advisory')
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

    v_out := public.insurance_recon_apply_source_facts_semantics_dbl0274(
      v_out, p_evidence_type, p_claim_norm, v_status
    );
    IF nullif(btrim(v_out->>'main_inr'), '')::numeric > 0.01 THEN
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
$function$;


CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match(p_match_key text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_key text;
  v_card_id integer;
  v_insurer text;
  v_claim_norm text;
  v_vehicle text;
  v_invoice text;
  v_raw_main numeric(14,2);
  v_raw_gst numeric(14,2);
  v_raw_tds numeric(14,2);
  v_eff_main numeric(14,2);
  v_eff_gst numeric(14,2);
  v_eff_tds numeric(14,2);
  v_eff_liab numeric(14,2);
  v_kpi_main numeric(14,2);
  v_kpi_gst numeric(14,2);
  v_kpi_tds numeric(14,2);
  v_posted_main numeric(14,2);
  v_posted_gst numeric(14,2);
  v_posted_tds numeric(14,2);
  v_batch_amt numeric(14,2);
  v_action text := 'OK';
  v_confidence smallint;
  v_utr text;
  v_msgs jsonb := '[]'::jsonb;
  v_exceptions text[] := '{}'::text[];
  v_mail_do numeric(14,2);
  v_internal_do numeric(14,2);
  v_mver text;
  v_kpi_rev text;
  v_use_new_kpi boolean;
  v_integrity jsonb;
  v_dup_fin boolean := false;
  v_prev_card integer;
BEGIN
  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN RETURN; END IF;

  v_mver := public.insurance_recon_matcher_version();
  v_kpi_rev := public.insurance_recon_kpi_calculation_revision();
  v_use_new_kpi := (v_kpi_rev = '20261205-dbl-0128');

  SELECT cs.repair_card_id INTO v_prev_card
  FROM public.insurance_recon_claim_status cs
  WHERE cs.match_key = v_key;

  v_integrity := jsonb_build_object(
    'kpi_calculation', CASE WHEN v_use_new_kpi THEN 'effective_component_sums' ELSE 'raw_net_sum_v2' END,
    'kpi_calculation_revision', v_kpi_rev,
    'matcher_setting', v_mver,
    'matcher_resolver_revision', '20261210-dbl-0180',
    'card_link_rule', 'accumulated_identity; placeholder_vrn_ignored; preserve_compatible_prior_link'
  );

  IF public.insurance_recon_financial_duplicate_dedup_enabled() THEN
    v_integrity := v_integrity || jsonb_build_object(
      'financial_duplicate_dedup', true,
      'financial_duplicate_dedup_revision', public.insurance_recon_financial_duplicate_dedup_revision()
    );
  END IF;

  IF public.insurance_recon_p2_classification_active_for_key(v_key) THEN
    v_integrity := v_integrity || jsonb_build_object(
      'p2_classification_active', true,
      'p2_classification_revision', public.insurance_recon_phase2_classification_revision()
    );
  END IF;

  IF public.insurance_recon_phase2_setting_enabled('phase2_p5_split_payment_rules_active') THEN
    v_integrity := v_integrity || jsonb_build_object('p5_split_payment_rules', true);
  END IF;

  SELECT i.insurer, i.claim_norm, i.vehicle, i.invoice
  INTO v_insurer, v_claim_norm, v_vehicle, v_invoice
  FROM public.insurance_recon_resolve_match_identity(v_key) i;

  v_card_id := public.insurance_recon_resolve_repair_card_for_match_key(v_key);

  IF v_card_id IS NOT NULL
     AND v_prev_card IS NOT NULL
     AND v_card_id = v_prev_card
     AND public.insurance_recon_match_repair_card_id(
       v_insurer, v_claim_norm, v_vehicle, v_invoice, NULL, 45, v_key
     ) IS NULL THEN
    v_integrity := v_integrity || jsonb_build_object(
      'card_link_preserved', true,
      'card_link_preserved_revision', '20261211-dbl-0193'
    );
  END IF;

  SELECT COALESCE(sum(net_inr), 0), COALESCE(sum(gst_inr), 0), COALESCE(sum(tds_inr), 0)
  INTO v_raw_main, v_raw_gst, v_raw_tds
  FROM public.insurance_recon_events
  WHERE match_key = v_key AND excluded_from_post = false AND event_type = 'payment_advisory' AND effective_status = 'active';

  v_eff_main := public.sum_insurance_recon_effective_component(v_key, 'MAIN');
  v_eff_gst := public.sum_insurance_recon_effective_component(v_key, 'GST');
  v_eff_tds := public.sum_insurance_recon_effective_component(v_key, 'TDS');
  v_eff_liab := public.insurance_recon_effective_liability_inr(v_key);

  v_integrity := public.insurance_recon_integrity_advice_flags(
    v_key, v_raw_main, v_raw_gst, v_eff_main, v_eff_gst, v_integrity
  );

  IF v_use_new_kpi THEN
    v_kpi_main := v_eff_main; v_kpi_gst := v_eff_gst; v_kpi_tds := v_eff_tds;
    SELECT EXISTS (
      SELECT 1 FROM (
        SELECT upper(btrim(utr)) AS utr_u, net_inr, gst_inr, payment_component, count(*) AS c
        FROM public.insurance_recon_events
        WHERE match_key = v_key AND event_type = 'payment_advisory' AND effective_status = 'active'
          AND NOT excluded_from_post AND utr IS NOT NULL AND btrim(utr) <> ''
        GROUP BY 1, 2, 3, 4 HAVING count(*) > 1
      ) d
    ) INTO v_dup_fin;
    IF v_dup_fin THEN
      v_integrity := v_integrity || jsonb_build_object('duplicate_financial_evidence', true);
      v_exceptions := array_append(v_exceptions, 'DUPLICATE_FINANCIAL_EVIDENCE');
      v_msgs := v_msgs || jsonb_build_array(jsonb_build_object(
        'code', 'DUPLICATE_FINANCIAL_EVIDENCE',
        'text', 'Repeated UTR/amount/component on active advisories (excluded from effective totals when dedup enabled)'));
    END IF;
  ELSE
    v_kpi_main := v_raw_main; v_kpi_gst := v_raw_gst; v_kpi_tds := v_raw_tds;
    IF v_mver = 'v3' THEN
      v_kpi_main := v_eff_main; v_kpi_gst := v_eff_gst; v_kpi_tds := v_eff_tds;
    END IF;
  END IF;

  IF public.bodyshop_recon_has_validated_payment_advice(v_key) THEN
    SELECT coalesce(ac.main_inr, 0), coalesce(ac.gst_inr, 0), coalesce(ac.tds_inr, 0)
      INTO v_kpi_main, v_kpi_gst, v_kpi_tds
      FROM public.bodyshop_recon_advised_components(v_key) ac;
    v_integrity := v_integrity || jsonb_build_object('matcher_kpi_source', 'bodyshop_recon_advised_components');
  END IF;

  v_posted_main := 0; v_posted_gst := 0; v_posted_tds := 0;
  IF v_card_id IS NOT NULL THEN
    SELECT
      COALESCE(sum(CASE WHEN component = 'MAIN' THEN amount ELSE 0 END), 0),
      COALESCE(sum(CASE WHEN component = 'GST' THEN amount ELSE 0 END), 0),
      COALESCE(sum(CASE WHEN component = 'TDS' THEN amount ELSE 0 END), 0)
    INTO v_posted_main, v_posted_gst, v_posted_tds
    FROM public.bodyshop_settlement_lines
    WHERE repair_card_id = v_card_id AND party = 'insurance' AND is_reversed = false AND line_type = 'do_component';
  END IF;

  v_confidence := public.insurance_recon_compute_match_confidence(
    v_card_id, v_key, v_insurer, v_claim_norm, v_vehicle
  );
  v_integrity := v_integrity || jsonb_build_object(
    'match_confidence_revision', '20261211-dbl-0193'
  );

  v_mail_do := public._insurance_recon_effective_mail_do(v_key);
  IF v_card_id IS NOT NULL THEN v_internal_do := public._insurance_recon_internal_do_amount(v_card_id); END IF;

  IF v_card_id IS NULL THEN
    v_exceptions := array_append(v_exceptions, 'NO_CARD');
    IF nullif(btrim(v_claim_norm), '') IS NOT NULL
      AND public.insurance_recon_reg_norm_for_card_link(v_vehicle) <> ''
      AND public.normalize_insurer_for_recon(v_insurer) IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.bodyshop_repair_cards c
        INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
        WHERE public._recon_reg_norm(c.reg_number) = public.insurance_recon_reg_norm_for_card_link(v_vehicle)
          AND nullif(btrim(c.claim_intimation_no), '') IS NOT NULL
          AND public.normalize_insurance_claim_no(c.claim_intimation_no) <> btrim(v_claim_norm)
          AND (
            public.normalize_insurer_for_recon(c.insurance_company) = public.normalize_insurer_for_recon(v_insurer)
            OR public.normalize_insurer_for_recon(s.invoice_account) = public.normalize_insurer_for_recon(v_insurer)
          )
      ) THEN
      v_msgs := v_msgs || jsonb_build_array(jsonb_build_object(
        'code', 'NO_CARD',
        'text', 'No repair card for this claim; same VRN has another JC with a different claim number'));
    ELSE
      v_msgs := v_msgs || jsonb_build_array(jsonb_build_object('code', 'NO_CARD', 'text', 'No repair card for match_key'));
    END IF;
  ELSE
    IF (v_internal_do IS NULL OR v_internal_do <= 0) THEN
      IF v_mail_do IS NOT NULL AND v_mail_do > 0 THEN v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      ELSIF v_kpi_main > 0.01 THEN v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      END IF;
    END IF;
    IF v_mail_do IS NOT NULL AND v_mail_do > 0 AND v_internal_do IS NOT NULL AND v_internal_do > 0
      AND abs(v_internal_do - v_mail_do) > 0.50 THEN
      v_exceptions := array_append(v_exceptions, 'DO_AMOUNT_MISMATCH');
    END IF;
    IF v_kpi_main > 0.01 AND v_posted_main < 0.01 THEN
      v_exceptions := array_append(v_exceptions, 'POST_MISSING');
    ELSIF v_kpi_main > 0.01 AND abs(v_posted_main - v_kpi_main) > 0.01 THEN
      SELECT max(net_inr) INTO v_batch_amt
      FROM public.insurance_recon_events e
      WHERE e.excluded_from_post = true AND e.evidence_type ILIKE 'batch control' AND e.utr IS NOT NULL
        AND e.utr IN (SELECT utr FROM public.insurance_recon_events WHERE match_key = v_key AND utr IS NOT NULL AND excluded_from_post = false);
      IF v_batch_amt IS NOT NULL AND abs(v_posted_main - v_batch_amt) <= 0.01 THEN
        v_exceptions := array_append(v_exceptions, 'BATCH_LEAK');
      ELSE v_exceptions := array_append(v_exceptions, 'AMOUNT_MISMATCH');
      END IF;
    ELSIF (v_kpi_gst > 0.01 AND v_posted_gst + 0.01 < v_kpi_gst)
       OR (v_kpi_tds > 0.01 AND v_posted_tds + 0.01 < v_kpi_tds)
       OR (v_kpi_main > 0.01 AND v_posted_main + 0.01 < v_kpi_main) THEN
      v_exceptions := array_append(v_exceptions, 'AMOUNT_MISMATCH');
    END IF;
    v_utr := public.insurance_recon_resolve_advice_utr(v_key);
    IF v_kpi_main > 0.01 AND v_posted_main > 0.01 AND (v_utr IS NULL OR btrim(COALESCE(v_utr, '')) = '') THEN
      v_exceptions := array_append(v_exceptions, 'REF_MISSING');
    END IF;
    IF v_kpi_main <= 0.01
       AND public.insurance_recon_match_has_mailbox_advice_money_facts(v_key)
       AND NOT public.bodyshop_recon_has_validated_payment_advice(v_key) THEN
      v_exceptions := array_append(v_exceptions, 'MAILBOX_ADVICE_UNVALIDATED');
      v_msgs := v_msgs || jsonb_build_array(jsonb_build_object(
        'code', 'MAILBOX_ADVICE_UNVALIDATED',
        'text', 'Mailbox payment advice captured with amounts in source_facts but engine totals are still zero'));
    END IF;
  END IF;

  IF array_length(v_exceptions, 1) IS NULL THEN v_action := 'OK';
  ELSE
    v_action := 'OK';
    IF 'NO_CARD' = ANY (v_exceptions) THEN v_action := 'NO_CARD';
    ELSIF 'DO_CAPTURE_MISSING' = ANY (v_exceptions) THEN v_action := 'DO_CAPTURE_MISSING';
    ELSIF 'DO_AMOUNT_MISMATCH' = ANY (v_exceptions) AND v_card_id IS NULL THEN v_action := 'DO_AMOUNT_MISMATCH';
    ELSIF 'POST_MISSING' = ANY (v_exceptions) THEN v_action := 'POST_MISSING';
    ELSIF 'REF_MISSING' = ANY (v_exceptions) THEN v_action := 'REF_MISSING';
    ELSIF 'AMOUNT_MISMATCH' = ANY (v_exceptions) THEN v_action := 'AMOUNT_MISMATCH';
    ELSIF 'BATCH_LEAK' = ANY (v_exceptions) THEN v_action := 'BATCH_LEAK';
    ELSIF 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (v_exceptions) THEN v_action := 'DUPLICATE_FINANCIAL_EVIDENCE';
    ELSIF 'MAILBOX_ADVICE_UNVALIDATED' = ANY (v_exceptions) THEN v_action := 'POST_MISSING';
    END IF;
  END IF;

  INSERT INTO public.insurance_recon_claim_status (
    match_key, repair_card_id, match_confidence, last_event_at, action_code,
    suggested_main, suggested_gst, suggested_tds, suggested_reference, messages, updated_at,
    exception_codes, mail_do_inr, internal_do_inr,
    effective_main, effective_gst, effective_tds, effective_liability_inr,
    matcher_version_used, integrity_flags
  ) VALUES (
    v_key, v_card_id, v_confidence, now(), v_action,
    NULLIF(v_kpi_main, 0), NULLIF(v_kpi_gst, 0), NULLIF(v_kpi_tds, 0),
    v_utr, v_msgs, now(),
    COALESCE(v_exceptions, '{}'::text[]), v_mail_do, v_internal_do,
    NULLIF(v_eff_main, 0), NULLIF(v_eff_gst, 0), NULLIF(v_eff_tds, 0), NULLIF(v_eff_liab, 0),
    v_mver, v_integrity
  )
  ON CONFLICT (match_key) DO UPDATE SET
    repair_card_id = EXCLUDED.repair_card_id,
    match_confidence = EXCLUDED.match_confidence,
    last_event_at = GREATEST(insurance_recon_claim_status.last_event_at, EXCLUDED.last_event_at),
    action_code = EXCLUDED.action_code,
    suggested_main = EXCLUDED.suggested_main,
    suggested_gst = EXCLUDED.suggested_gst,
    suggested_tds = EXCLUDED.suggested_tds,
    suggested_reference = EXCLUDED.suggested_reference,
    messages = EXCLUDED.messages,
    updated_at = now(),
    exception_codes = EXCLUDED.exception_codes,
    mail_do_inr = EXCLUDED.mail_do_inr,
    internal_do_inr = EXCLUDED.internal_do_inr,
    effective_main = EXCLUDED.effective_main,
    effective_gst = EXCLUDED.effective_gst,
    effective_tds = EXCLUDED.effective_tds,
    effective_liability_inr = EXCLUDED.effective_liability_inr,
    matcher_version_used = EXCLUDED.matcher_version_used,
    integrity_flags = EXCLUDED.integrity_flags;
  PERFORM public._insurance_recon_post_ingest_card_sync(v_key);
END;
$function$;


COMMIT;
