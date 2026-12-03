-- Read-only: reconciliation exception counts (run after DBL-0113 + backfill).
SELECT
  count(*)::int AS total_status_rows,
  count(*) FILTER (WHERE COALESCE(cardinality(exception_codes), 0) = 0 AND COALESCE(action_code, 'OK') = 'OK')::int AS reconciled_ok,
  count(*) FILTER (WHERE 'NO_CARD' = ANY (COALESCE(exception_codes, '{}'::text[])))::int AS no_card,
  count(*) FILTER (WHERE 'DO_CAPTURE_MISSING' = ANY (COALESCE(exception_codes, '{}'::text[])))::int AS do_missing,
  count(*) FILTER (WHERE 'DO_AMOUNT_MISMATCH' = ANY (COALESCE(exception_codes, '{}'::text[])))::int AS do_mismatch,
  count(*) FILTER (WHERE 'POST_MISSING' = ANY (COALESCE(exception_codes, '{}'::text[])))::int AS post_missing,
  count(*) FILTER (WHERE 'REF_MISSING' = ANY (COALESCE(exception_codes, '{}'::text[])))::int AS ref_missing,
  count(*) FILTER (WHERE 'AMOUNT_MISMATCH' = ANY (COALESCE(exception_codes, '{}'::text[])))::int AS amount_mismatch,
  count(*) FILTER (WHERE 'BATCH_LEAK' = ANY (COALESCE(exception_codes, '{}'::text[])))::int AS batch_leak,
  count(*) FILTER (
    WHERE COALESCE(cardinality(exception_codes), 0) > 0
      OR (action_code IS NOT NULL AND action_code <> 'OK' AND (exception_codes IS NULL OR cardinality(exception_codes) = 0))
  )::int AS needs_action_legacy
FROM public.insurance_recon_claim_status;