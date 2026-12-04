-- E0: ICICI Lombard MOT18182634 — GST-only events 511, 483
SELECT id, source_event_id, event_type, ingested_at, insurer, claim_raw, claim_norm, match_key,
       net_inr, gst_inr, tds_inr, gross_inr, utr, evidence_type, excluded_from_post, email_subject
FROM public.insurance_recon_events
WHERE id IN (511, 483)
   OR claim_norm ILIKE '%MOT18182634%'
   OR claim_raw ILIKE '%MOT18182634%'
ORDER BY id;

SELECT match_key, action_code, exception_codes,
       suggested_main, suggested_gst, suggested_tds, suggested_reference
FROM public.insurance_recon_claim_status cs
WHERE EXISTS (
  SELECT 1 FROM public.insurance_recon_events e
  WHERE e.match_key = cs.match_key AND e.claim_norm ILIKE '%MOT18182634%'
);