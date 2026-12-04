SELECT id, source_event_id, event_type, ingested_at, email_date_ist, insurer, claim_raw, claim_norm, match_key,
       net_inr, gross_inr, gst_inr, tds_inr, do_amount_inr, utr, evidence_type, excluded_from_post, email_subject
FROM public.insurance_recon_events
WHERE utr ILIKE '%DEUTH00633610586X%'
   OR claim_norm ILIKE '%3001672209%'
ORDER BY id;