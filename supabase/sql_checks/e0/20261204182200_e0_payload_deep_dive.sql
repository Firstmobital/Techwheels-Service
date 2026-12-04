SELECT id, source_event_id, event_type, net_inr, gst_inr, tds_inr, gross_inr, do_amount_inr,
       utr, evidence_type, excluded_from_post, exception_category, exception_detail,
       email_subject, gmail_references, payload
FROM public.insurance_recon_events
WHERE id IN (644, 636, 765, 705, 483, 511)
ORDER BY id;