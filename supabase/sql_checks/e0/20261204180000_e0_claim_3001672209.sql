-- E0 read-only: Tata AIG 3001672209 / UTR DEUTH00633610586X
SELECT id, source_event_id, event_type, ingested_at, email_date_ist, insurer, claim_raw, claim_norm, match_key,
       net_inr, gross_inr, gst_inr, tds_inr, other_deductions_inr, do_amount_inr, utr, evidence_type,
       excluded_from_post, email_subject
FROM public.insurance_recon_events
WHERE claim_norm ILIKE '%3001672209%'
   OR claim_raw ILIKE '%3001672209%'
   OR utr ILIKE '%DEUTH00633610586X%'
ORDER BY ingested_at, id;

SELECT cs.*
FROM public.insurance_recon_claim_status cs
WHERE cs.match_key ILIKE '%3001672209%'
   OR EXISTS (
     SELECT 1 FROM public.insurance_recon_events e
     WHERE e.match_key = cs.match_key AND (e.claim_norm ILIKE '%3001672209%' OR e.utr ILIKE '%DEUTH00633610586X%')
   );