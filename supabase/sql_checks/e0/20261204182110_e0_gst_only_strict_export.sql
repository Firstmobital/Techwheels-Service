SELECT e.id AS event_id,
       e.source_event_id,
       e.ingested_at,
       e.email_date_ist,
       e.insurer,
       e.claim_raw,
       e.claim_norm,
       e.match_key,
       e.net_inr,
       e.gst_inr,
       e.tds_inr,
       e.gross_inr,
       e.utr,
       e.evidence_type,
       e.gmail_references,
       e.email_subject,
       'strict_net_eq_gst' AS e0_heuristic_bucket,
       cs.suggested_main,
       cs.suggested_gst,
       cs.action_code
FROM public.insurance_recon_events e
LEFT JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
WHERE public.insurance_recon_event_is_operational(e.source_event_id)
  AND e.event_type = 'payment_advisory'
  AND COALESCE(e.excluded_from_post, false) = false
  AND COALESCE(e.gst_inr, 0) > 0.01
  AND abs(COALESCE(e.net_inr, 0) - COALESCE(e.gst_inr, 0)) <= 0.02
ORDER BY e.insurer, e.claim_norm, e.id;