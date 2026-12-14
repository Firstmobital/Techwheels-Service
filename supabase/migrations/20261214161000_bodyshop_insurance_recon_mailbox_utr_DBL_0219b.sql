-- DBL-0219b: Resolve mailbox source_facts payment references (e.g. Tata XUTR/DEUTH…) for REF_MISSING.

CREATE OR REPLACE FUNCTION public.insurance_recon_extract_utr_from_text(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(
    nullif(
      btrim(
        substring(
          COALESCE(p_text, '') FROM
          '(?i)(?:utr|neft|rtgs|ref(?:erence)?|txn|transaction)[:\s#\-/]*([A-Za-z0-9]{10,30})'
        )
      ),
      ''
    ),
    nullif(
      btrim(
        substring(COALESCE(p_text, '') FROM '(?i)(DEUT[HX][0-9A-Z]{10,28})')
      ),
      ''
    )
  );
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
    UNION ALL
    SELECT e.utr, e.payment_notes, e.payload, 2 AS src_ord, e.ingested_at
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type = 'mailbox_evidence'
      AND e.effective_status = 'active'
      AND coalesce(e.excluded_from_post, false)
      AND coalesce(
        public.sum_insurance_recon_effective_component(btrim(p_match_key), 'MAIN'),
        0
      ) > 0.01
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
    SELECT public.insurance_recon_extract_utr_from_text(
      a.payload->'extracted_payment'->'source_facts'->>'payment_mode_reference_as_printed'
    ), 7 FROM ordered a
    UNION ALL
    SELECT public.insurance_recon_extract_utr_from_text(
      a.payload->'extracted_payment'->'source_facts'->>'utr'
    ), 8 FROM ordered a
    UNION ALL
    SELECT public.insurance_recon_extract_utr_from_text(a.payment_notes), 9 FROM ordered a
    UNION ALL
    SELECT public.insurance_recon_extract_utr_from_text(a.payload->>'payment_notes'), 10 FROM ordered a
  )
  SELECT ref
  FROM candidates
  WHERE ref IS NOT NULL AND btrim(ref) <> ''
  ORDER BY ord
  LIMIT 1;
$$;

COMMENT ON FUNCTION public.insurance_recon_resolve_advice_utr(text) IS
  'DBL-0219b: UTR from payment_advisory, partial-validated advisories, and mailbox_evidence source_facts when MAIN is effective.';