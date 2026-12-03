SELECT COUNT(*)::int AS total_events
FROM insurance_recon_events
WHERE source_event_id NOT LIKE 'w1-smoke%'
  AND source_event_id NOT LIKE 'w2-edge-smoke%'
  AND source_event_id NOT LIKE 'mcp-smoke%';