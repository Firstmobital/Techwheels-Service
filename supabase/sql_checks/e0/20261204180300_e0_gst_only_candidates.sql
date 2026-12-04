-- E0: GST-only candidate heuristic (no payment_component column yet)
-- Candidate A: payment_advisory, not excluded, gst_inr > 0 AND (net_inr IS NULL OR net_inr <= 0.01 OR net_inr = gst_inr)
-- Candidate B: payment_advisory with gst_inr > 0 and net_inr < gst_inr (GST folded into main risk)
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
SELECT insurer,
       count(*)::int AS event_count,
       count(DISTINCT match_key)::int AS claim_count
FROM candidates
GROUP BY insurer
ORDER BY event_count DESC;

SELECT count(*)::int AS total_gst_only_candidate_events FROM (
  SELECT id FROM operational
  WHERE event_type = 'payment_advisory'
    AND COALESCE(excluded_from_post, false) = false
    AND COALESCE(gst_inr, 0) > 0.01
    AND (
      COALESCE(net_inr, 0) <= 0.01
      OR abs(COALESCE(net_inr, 0) - COALESCE(gst_inr, 0)) <= 0.02
      OR (COALESCE(net_inr, 0) > 0 AND COALESCE(net_inr, 0) < COALESCE(gst_inr, 0))
    )
) t;