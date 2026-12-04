-- insurance_do rows with net_inr populated (liability stored as payment_advisory field)
SELECT count(*)::int AS insurance_do_with_net_inr
FROM public.insurance_recon_events e
WHERE public.insurance_recon_event_is_operational(e.source_event_id)
  AND e.event_type = 'insurance_do'
  AND COALESCE(e.net_inr, 0) > 0.01;

SELECT id, claim_norm, net_inr, do_amount_inr, gst_inr, tds_inr, evidence_type
FROM public.insurance_recon_events e
WHERE public.insurance_recon_event_is_operational(e.source_event_id)
  AND e.event_type = 'insurance_do'
  AND COALESCE(e.net_inr, 0) > 0.01
LIMIT 15;