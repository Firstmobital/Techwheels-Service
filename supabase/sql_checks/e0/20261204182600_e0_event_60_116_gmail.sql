SELECT id, event_type, net_inr, gst_inr, tds_inr, do_amount_inr,
       gmail_references, email_subject, payload
FROM public.insurance_recon_events
WHERE id IN (60, 116, 117)
ORDER BY id;