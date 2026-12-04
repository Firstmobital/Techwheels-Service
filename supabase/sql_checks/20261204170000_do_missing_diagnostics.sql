-- DO missing diagnostics (operator read-only).
WITH cs AS (
  SELECT
    cs.match_key,
    cs.repair_card_id,
    cs.exception_codes,
    cs.action_code,
    cs.suggested_main,
    cs.mail_do_inr,
    cs.internal_do_inr,
  public._insurance_recon_internal_do_amount(cs.repair_card_id) AS live_internal_do,
    COALESCE(cs.suggested_main, 0) AS sug
  FROM public.insurance_recon_claim_status cs
  WHERE cs.last_event_at >= '2026-03-01T00:00:00+05:30'::timestamptz
)
SELECT 'do_capture_in_db' AS metric, count(*)::int AS n
FROM cs WHERE 'DO_CAPTURE_MISSING' = ANY (exception_codes)
UNION ALL
SELECT 'post_missing_in_db', count(*)::int FROM cs WHERE 'POST_MISSING' = ANY (exception_codes)
UNION ALL
SELECT 'card_matched_advice_gt0_internal_le0', count(*)::int
FROM cs
WHERE repair_card_id IS NOT NULL
  AND (live_internal_do IS NULL OR live_internal_do <= 0)
  AND sug > 0.01
UNION ALL
SELECT 'card_matched_advice_gt0_internal_gt0', count(*)::int
FROM cs
WHERE repair_card_id IS NOT NULL
  AND live_internal_do > 0
  AND sug > 0.01
UNION ALL
SELECT 'internal_do_zero_but_not_flagged', count(*)::int
FROM cs
WHERE repair_card_id IS NOT NULL
  AND (live_internal_do IS NULL OR live_internal_do <= 0)
  AND sug > 0.01
  AND NOT ('DO_CAPTURE_MISSING' = ANY (exception_codes))
UNION ALL
SELECT 'mail_do_events', count(DISTINCT match_key)::int
FROM public.insurance_recon_events
WHERE event_type = 'insurance_do' AND ingested_at >= '2026-03-01T00:00:00+05:30'::timestamptz;