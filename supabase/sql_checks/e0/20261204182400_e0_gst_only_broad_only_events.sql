WITH operational AS (
  SELECT e.*
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.event_type = 'payment_advisory'
    AND COALESCE(e.excluded_from_post, false) = false
    AND COALESCE(e.gst_inr, 0) > 0.01
),
strict AS (
  SELECT id FROM operational WHERE abs(COALESCE(net_inr, 0) - COALESCE(gst_inr, 0)) <= 0.02
),
broad AS (
  SELECT * FROM operational
  WHERE COALESCE(net_inr, 0) <= 0.01
     OR abs(COALESCE(net_inr, 0) - COALESCE(gst_inr, 0)) <= 0.02
     OR (COALESCE(net_inr, 0) > 0 AND COALESCE(net_inr, 0) < COALESCE(gst_inr, 0))
)
SELECT b.id, b.insurer, b.claim_norm, b.net_inr, b.gst_inr, b.utr, b.source_event_id
FROM broad b
LEFT JOIN strict s ON s.id = b.id
WHERE s.id IS NULL
ORDER BY b.id;