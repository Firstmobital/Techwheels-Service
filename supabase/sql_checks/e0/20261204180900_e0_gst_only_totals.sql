WITH operational AS (
  SELECT e.*
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
),
candidates AS (
  SELECT *
  FROM operational
  WHERE event_type = 'payment_advisory'
    AND COALESCE(excluded_from_post, false) = false
    AND COALESCE(gst_inr, 0) > 0.01
    AND (
      COALESCE(net_inr, 0) <= 0.01
      OR abs(COALESCE(net_inr, 0) - COALESCE(gst_inr, 0)) <= 0.02
      OR (COALESCE(net_inr, 0) > 0 AND COALESCE(net_inr, 0) < COALESCE(gst_inr, 0))
    )
)
SELECT insurer, count(*)::int AS events, count(DISTINCT match_key)::int AS claims
FROM candidates
GROUP BY insurer
ORDER BY events DESC;