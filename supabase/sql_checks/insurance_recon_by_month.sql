SELECT to_char(
         date_trunc('month', COALESCE(email_date_ist, payment_date, (ingested_at AT TIME ZONE 'Asia/Kolkata')::date)),
         'YYYY-MM'
       ) AS month_ist,
       COUNT(*)::int AS cnt
FROM insurance_recon_events
WHERE source_event_id NOT LIKE 'w1-smoke%'
  AND source_event_id NOT LIKE 'w2-edge-smoke%'
  AND source_event_id NOT LIKE 'mcp-smoke%'
GROUP BY 1
ORDER BY 1 DESC;