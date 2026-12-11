-- DBL-0190b: UTR from Bajaj rows[]; prefer workbook over bank payee when fin_fp duplicates.

CREATE OR REPLACE FUNCTION public.insurance_recon_extracted_payment_utr(p_payload jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT nullif(btrim(coalesce(
    p_payload->'extracted_payment'->>'utr',
    p_payload->>'utr',
    (
      SELECT nullif(btrim(elem->>'utr'), '')
      FROM jsonb_array_elements(COALESCE(p_payload->'extracted_payment'->'rows', '[]'::jsonb)) AS elem
      WHERE nullif(btrim(elem->>'utr'), '') IS NOT NULL
      LIMIT 1
    )
  )), '');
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
          WHEN 'bajaj_workbook_payment_lines' THEN 0
          WHEN 'bank_payee_source_report_rows' THEN 2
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