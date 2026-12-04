SELECT 'events' AS layer, e.id::text, e.event_type, e.net_inr::text, e.gst_inr::text, e.tds_inr::text,
       e.do_amount_inr::text, e.gross_inr::text, e.utr, e.excluded_from_post::text, e.email_date_ist::text
FROM public.insurance_recon_events e
WHERE e.match_key = 'Tata AIG|3001672209' OR e.utr ILIKE '%DEUTH00633610586X%'
UNION ALL
SELECT 'claim_status', NULL, cs.action_code, cs.suggested_main::text, cs.suggested_gst::text, cs.suggested_tds::text,
       cs.mail_do_inr::text, cs.internal_do_inr::text, cs.suggested_reference, NULL, NULL
FROM public.insurance_recon_claim_status cs
WHERE cs.match_key = 'Tata AIG|3001672209';