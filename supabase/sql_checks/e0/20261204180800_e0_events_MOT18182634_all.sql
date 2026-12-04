SELECT id, source_event_id, event_type, ingested_at, net_inr, gst_inr, tds_inr, gross_inr, utr,
       evidence_type, excluded_from_post, email_subject
FROM public.insurance_recon_events
WHERE match_key = 'ICICI Lombard|MOT18182634'
ORDER BY id;