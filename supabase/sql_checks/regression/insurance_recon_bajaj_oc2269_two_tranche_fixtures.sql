-- Bajaj OC271401187000002269 — two-tranche regression (Oct MAIN/TDS + Nov GST_ONLY + excluded bank).
-- Uses golden: source_event_id prefix only; does not touch production ids 237–239 / 597–599.

DELETE FROM public.insurance_recon_events WHERE source_event_id LIKE 'golden:bajaj2269:%';
DELETE FROM public.insurance_recon_claim_status WHERE match_key = 'Bajaj General|OC271401187000002269';


-- November GST_ONLY tranche (production-shaped)
SELECT public.ingest_insurance_recon_event(
  '{"source_event_id":"golden:bajaj2269:nov-gst-820g","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1870-00002269","claim_norm":"OC271401187000002269","match_key":"Bajaj General|OC271401187000002269","vehicle":"RJ60CB5762","evidence_type":"Insurer advice","payment_component":"GST_ONLY","net_inr":1064,"gst_inr":1064,"utr":"SCBLN52026112100639324","email_date_ist":"2026-11-21","payment_notes":"Nov GST tranche"}'::jsonb
);
SELECT public.ingest_insurance_recon_event(
  '{"source_event_id":"golden:bajaj2269:nov-gst-821g","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1870-00002269","claim_norm":"OC271401187000002269","match_key":"Bajaj General|OC271401187000002269","vehicle":"RJ60CB5762","evidence_type":"Insurer advice","payment_component":"GST_ONLY","net_inr":1258,"gst_inr":1258,"utr":"SCBLN52026112100639324","email_date_ist":"2026-11-21"}'::jsonb
);
SELECT public.ingest_insurance_recon_event(
  '{"source_event_id":"golden:bajaj2269:nov-gst-822g","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1870-00002269","claim_norm":"OC271401187000002269","match_key":"Bajaj General|OC271401187000002269","vehicle":"RJ60CB5762","evidence_type":"Insurer advice","payment_component":"GST_ONLY","net_inr":1472,"gst_inr":1472,"utr":"SCBLN52026112100639324","email_date_ist":"2026-11-21"}'::jsonb
);

-- October excluded bank advice (out-of-order ingest after Nov)
SELECT public.ingest_insurance_recon_event(
  '{"source_event_id":"golden:bajaj2269:oct-bank-820","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1870-00002269","claim_norm":"OC271401187000002269","match_key":"Bajaj General|OC271401187000002269","vehicle":"RJ60CB5762","evidence_type":"Bank advice only","excluded_from_post":true,"net_inr":5794,"gst_inr":1064,"tds_inr":119,"utr":"SCBLN52026101600760025","email_date_ist":"2026-10-16"}'::jsonb
);
SELECT public.ingest_insurance_recon_event(
  '{"source_event_id":"golden:bajaj2269:oct-bank-821","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1870-00002269","claim_norm":"OC271401187000002269","match_key":"Bajaj General|OC271401187000002269","vehicle":"RJ60CB5762","evidence_type":"Bank advice only","excluded_from_post":true,"net_inr":6849,"gst_inr":1258,"tds_inr":140,"utr":"SCBLN52026101600760025","email_date_ist":"2026-10-16"}'::jsonb
);
SELECT public.ingest_insurance_recon_event(
  '{"source_event_id":"golden:bajaj2269:oct-bank-822","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1870-00002269","claim_norm":"OC271401187000002269","match_key":"Bajaj General|OC271401187000002269","vehicle":"RJ60CB5762","evidence_type":"Bank advice only","excluded_from_post":true,"net_inr":8016,"gst_inr":1472,"tds_inr":164,"utr":"SCBLN52026101600760025","email_date_ist":"2026-10-16"}'::jsonb
);

-- Production matcher v2 + P1 dedup KPI (do not set matcher_version v3)
INSERT INTO public.insurance_recon_settings (key, value) VALUES
  ('matcher_version', 'v2'),
  ('financial_duplicate_dedup', 'true'),
  ('financial_duplicate_dedup_revision', '20261205-dbl-0130'),
  ('kpi_calculation_revision', '20261205-dbl-0128')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

SELECT public.refresh_insurance_recon_match('Bajaj General|OC271401187000002269');