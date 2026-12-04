-- Reset TP20038298 golden to pre-supersede for MCP-only correction test
DELETE FROM public.insurance_recon_corrections
WHERE idempotency_key IN ('golden-tp-rev-full', 'mcp-tp-supersede-e2e');
DELETE FROM public.insurance_recon_events
WHERE source_event_id IN ('correction:golden-tp-rev-full', 'correction:mcp-tp-supersede-e2e')
   OR (match_key = 'Tata AIG|TP20038298' AND event_type = 'insurance_do' AND source_event_id <> 'golden:tp:do644');

UPDATE public.insurance_recon_events
SET effective_status = 'active',
    liability_amount_inr = 46895.70,
    do_amount_inr = 46895.70,
    tds_inr = 1083.58,
    record_version = record_version + 1
WHERE source_event_id = 'golden:tp:do644';

SELECT public.refresh_insurance_recon_match('Tata AIG|TP20038298');