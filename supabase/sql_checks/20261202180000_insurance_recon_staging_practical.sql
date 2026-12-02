-- Execution: This file can be run in one go.
-- BODYSHOP-INS-RECON-001 W1 practical smoke (service_role / management API).

SELECT public.ingest_insurance_recon_event(
  '{"source_event_id":"w1-smoke-20261202","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1801-00004240","net_inr":1215,"gst_inr":223,"tds_inr":25,"utr":"SCBLN52026110900643817","evidence_type":"Insurer advice"}'::jsonb
) AS first_ingest;

SELECT public.ingest_insurance_recon_event(
  '{"source_event_id":"w1-smoke-20261202","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1801-00004240","net_inr":1215}'::jsonb
)->>'status' AS second_should_be_duplicate;

SELECT public.ingest_insurance_recon_event(
  '{"source_event_id":"w1-smoke-batch-001","event_type":"payment_advisory","insurer":"Bajaj General","evidence_type":"Batch control","net_inr":34060,"utr":"SCBLN52026110900643817"}'::jsonb
)->'excluded_from_post' AS batch_control_should_exclude;