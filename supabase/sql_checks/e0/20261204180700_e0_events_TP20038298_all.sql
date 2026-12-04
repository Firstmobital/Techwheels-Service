SELECT id, source_event_id, event_type, ingested_at, net_inr, gst_inr, tds_inr, gross_inr, utr,
       evidence_type, excluded_from_post, exception_category, exception_detail, do_amount_inr
FROM public.insurance_recon_events
WHERE match_key = 'Tata AIG|TP20038298'
ORDER BY id;