DELETE FROM public.insurance_recon_corrections
WHERE idempotency_key LIKE 'golden%'
   OR idempotency_key LIKE 'golden-%'
   OR idempotency_key LIKE 'mcp-%'
   OR idempotency_key LIKE 'e2e-%'
   OR target_event_id IN (
     SELECT id FROM public.insurance_recon_events
     WHERE match_key IN (
       'ICICI Lombard|MOT18182634', 'Tata AIG|TP20038298', 'Tata AIG|3001672209'
     )
   );

DELETE FROM public.insurance_recon_events
WHERE source_event_id LIKE 'correction:%'
   OR supersedes_event_id IS NOT NULL;

DELETE FROM public.insurance_recon_events WHERE source_event_id LIKE 'golden:%';
DELETE FROM public.insurance_recon_claim_status WHERE match_key IN (
  'ICICI Lombard|MOT18182634', 'Tata AIG|TP20038298', 'Tata AIG|3001672209'
);

SELECT public.ingest_insurance_recon_event('{"source_event_id":"golden:mot:do","event_type":"insurance_do","insurer":"ICICI Lombard","claim_raw":"MOT18182634","evidence_type":"Liability authorization","do_amount_inr":13696}'::jsonb);
SELECT public.ingest_insurance_recon_event('{"source_event_id":"golden:mot:gst511","event_type":"payment_advisory","insurer":"ICICI Lombard","claim_raw":"MOT18182634","evidence_type":"Insurer advice","payment_component":"GST_ONLY","net_inr":390.68,"gst_inr":390.68,"utr":"IN22629403047167"}'::jsonb);
SELECT public.ingest_insurance_recon_event('{"source_event_id":"golden:mot:gst483","event_type":"payment_advisory","insurer":"ICICI Lombard","claim_raw":"MOT18182634","evidence_type":"Insurer advice","payment_component":"GST_ONLY","net_inr":1698.56,"gst_inr":1698.56,"utr":"IN22629403047182"}'::jsonb);
SELECT public.ingest_insurance_recon_event('{"source_event_id":"golden:mot:main705","event_type":"payment_advisory","insurer":"ICICI Lombard","claim_raw":"MOT18182634","evidence_type":"Insurer advice","net_inr":11606.76,"excluded_from_post":true}'::jsonb);

SELECT public.ingest_insurance_recon_event('{"source_event_id":"golden:tp:do644","event_type":"insurance_do","insurer":"Tata AIG","claim_raw":"TP20038298","evidence_type":"Liability authorization","net_inr":46895.70,"tds_inr":1083.58}'::jsonb);
SELECT public.ingest_insurance_recon_event('{"source_event_id":"golden:tp:pay636","event_type":"payment_advisory","insurer":"Tata AIG","claim_raw":"TP20038298","evidence_type":"Insurer advice","net_inr":63027.92,"gst_inr":9932.26,"tds_inr":1083.58,"utr":"DEUTH00628136174"}'::jsonb);
SELECT public.ingest_insurance_recon_event('{"source_event_id":"golden:tp:rev765","event_type":"exception","insurer":"Tata AIG","claim_raw":"TP20038298","evidence_type":"Liability authorization","excluded_from_post":true}'::jsonb);

SELECT public.ingest_insurance_recon_event('{"source_event_id":"golden:ta:do60","event_type":"insurance_do","insurer":"Tata AIG","claim_raw":"3001672209","evidence_type":"Liability authorization","do_amount_inr":20061.03,"gst_inr":2191.20,"tds_inr":336.97}'::jsonb);
SELECT public.ingest_insurance_recon_event('{"source_event_id":"golden:ta:pay116","event_type":"payment_advisory","insurer":"Tata AIG","claim_raw":"3001672209","evidence_type":"Insurer advice","net_inr":19724.07,"gst_inr":3060.18,"utr":"DEUTH00633610586X"}'::jsonb);

-- Production parity: matcher v2 + P1 dedup KPI (not v3).
INSERT INTO public.insurance_recon_settings (key, value) VALUES
  ('matcher_version', 'v2'),
  ('financial_duplicate_dedup', 'true'),
  ('financial_duplicate_dedup_revision', '20261205-dbl-0130'),
  ('kpi_calculation_revision', '20261205-dbl-0128')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

SELECT public.refresh_insurance_recon_match('ICICI Lombard|MOT18182634');
SELECT public.refresh_insurance_recon_match('Tata AIG|TP20038298');
SELECT public.refresh_insurance_recon_match('Tata AIG|3001672209');