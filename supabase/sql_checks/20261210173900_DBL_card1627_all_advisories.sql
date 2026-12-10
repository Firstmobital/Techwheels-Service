SELECT e.id, e.event_type, e.excluded_from_post, e.net_inr, e.tds_inr, e.gst_inr, e.payment_component
FROM public.insurance_recon_events e
WHERE e.match_key = 'ICICI Lombard|MOT18422616'
  AND e.event_type = 'payment_advisory';

SELECT public.sync_bodyshop_insurance_recon_for_card(1627, true, false) AS dry_sync;