WITH operational AS (
  SELECT e.*
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.event_type = 'payment_advisory'
    AND COALESCE(e.excluded_from_post, false) = false
    AND COALESCE(e.gst_inr, 0) > 0.01
    AND abs(COALESCE(e.net_inr, 0) - COALESCE(e.gst_inr, 0)) <= 0.02
)
SELECT insurer, count(*)::int AS events, count(DISTINCT match_key)::int AS claims
FROM operational
GROUP BY insurer
ORDER BY events DESC;