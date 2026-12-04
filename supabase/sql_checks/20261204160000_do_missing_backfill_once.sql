-- One-time matcher backfill after DBL-0113/0118 (operator).
SELECT public.refresh_insurance_recon_match_all('2026-03-01T00:00:00+05:30'::timestamptz) AS keys_refreshed;

SELECT count(*)::int AS do_capture_missing
FROM public.insurance_recon_claim_status cs
WHERE 'DO_CAPTURE_MISSING' = ANY (cs.exception_codes)
   OR cs.action_code = 'DO_CAPTURE_MISSING';