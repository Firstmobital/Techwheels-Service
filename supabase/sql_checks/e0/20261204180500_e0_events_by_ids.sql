SELECT id, source_event_id, event_type, ingested_at, email_date_ist, insurer, claim_raw, claim_norm, match_key,
       net_inr, gross_inr, gst_inr, tds_inr, utr, evidence_type, excluded_from_post,
       exception_category, do_amount_inr, email_subject
FROM public.insurance_recon_events
WHERE id IN (644, 636, 765, 511, 483)
ORDER BY id;