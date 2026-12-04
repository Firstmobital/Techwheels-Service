-- E0: Tata AIG TP20038298 — events 644, 636, exception 765
SELECT id, source_event_id, event_type, ingested_at, insurer, claim_raw, claim_norm, match_key,
       net_inr, gst_inr, tds_inr, gross_inr, utr, evidence_type, excluded_from_post,
       exception_category, exception_detail, email_subject,
       left(payload::text, 400) AS payload_head
FROM public.insurance_recon_events
WHERE id IN (644, 636, 765)
   OR claim_norm ILIKE '%TP20038298%'
   OR claim_raw ILIKE '%TP20038298%'
ORDER BY id;

SELECT match_key, repair_card_id, action_code, exception_codes,
       suggested_main, suggested_gst, suggested_tds, mail_do_inr, internal_do_inr, messages
FROM public.insurance_recon_claim_status cs
WHERE EXISTS (
  SELECT 1 FROM public.insurance_recon_events e
  WHERE e.match_key = cs.match_key AND (e.id IN (644, 636, 765) OR e.claim_norm ILIKE '%TP20038298%')
);