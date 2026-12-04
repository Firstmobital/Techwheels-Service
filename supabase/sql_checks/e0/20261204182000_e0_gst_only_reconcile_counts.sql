-- E0 reconcile: strict vs broad GST-only heuristics (operational payment_advisory, not excluded)
WITH operational AS (
  SELECT e.*
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.event_type = 'payment_advisory'
    AND COALESCE(e.excluded_from_post, false) = false
    AND COALESCE(e.gst_inr, 0) > 0.01
),
strict AS (
  SELECT id FROM operational
  WHERE abs(COALESCE(net_inr, 0) - COALESCE(gst_inr, 0)) <= 0.02
),
broad AS (
  SELECT id FROM operational
  WHERE COALESCE(net_inr, 0) <= 0.01
     OR abs(COALESCE(net_inr, 0) - COALESCE(gst_inr, 0)) <= 0.02
     OR (COALESCE(net_inr, 0) > 0 AND COALESCE(net_inr, 0) < COALESCE(gst_inr, 0))
),
only_broad AS (
  SELECT b.id FROM broad b LEFT JOIN strict s ON s.id = b.id WHERE s.id IS NULL
)
SELECT 'strict_net_equals_gst' AS bucket, count(*)::int AS n FROM strict
UNION ALL
SELECT 'broad_heuristic', count(*)::int FROM broad
UNION ALL
SELECT 'in_broad_not_strict', count(*)::int FROM only_broad;