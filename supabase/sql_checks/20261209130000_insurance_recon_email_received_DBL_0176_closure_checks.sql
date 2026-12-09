-- DBL-0175/0176 closure: email received integrity (read-only production checks)

SELECT
  e.id,
  e.source_event_id,
  e.email_received_precision,
  e.source_email_received_at::text AS received_at,
  e.net_inr::text
FROM public.insurance_recon_events e
WHERE e.id IN (3080, 3081, 3108, 1707)
ORDER BY e.id;

-- Expected after smoke/test rollback: 3080/3081 unknown + null; 3108 date_only noon IST; 1707 unknown.

SELECT
  correction_kind,
  count(*)::int AS rows
FROM public.insurance_recon_email_received_audit
GROUP BY 1
ORDER BY 1;

SELECT proname
FROM pg_proc
WHERE proname IN (
  'insurance_recon_try_enrich_event_email_received',
  'get_insurance_recon_email_received_progress'
);