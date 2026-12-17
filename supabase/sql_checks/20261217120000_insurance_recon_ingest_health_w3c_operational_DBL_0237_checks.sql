-- DBL-0237 paired checks (read-only)
SELECT jsonb_build_object(
  'fn_exists', EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_insurance_recon_ingest_health'
  ),
  'sample_has_session_state', (
  SELECT (public.get_insurance_recon_ingest_health() ? 'mcp_oauth_session_state')
    AND (public.get_insurance_recon_ingest_health() ? 'ingest_execution_state')
    AND (public.get_insurance_recon_ingest_health() ? 'mcp_oauth_refresh_is_recent')
  )
) AS checks;