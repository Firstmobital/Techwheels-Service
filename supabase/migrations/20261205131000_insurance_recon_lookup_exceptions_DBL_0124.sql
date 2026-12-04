-- BODYSHOP-INS-RECON-001 E2 — lookup + unresolved exceptions (read paths)

CREATE OR REPLACE FUNCTION public.lookup_insurance_recon_source_event(p_source_event_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'found', true,
        'event_id', e.id,
        'source_event_id', e.source_event_id,
        'match_key', e.match_key,
        'event_type', e.event_type,
        'ingested_at', e.ingested_at,
        'utr', e.utr,
        'gmail_references', e.gmail_references,
        'payment_component', e.payment_component,
        'effective_status', e.effective_status
      )
      FROM public.insurance_recon_events e
      WHERE e.source_event_id = nullif(btrim(p_source_event_id), '')
      LIMIT 1
    ),
    jsonb_build_object('found', false, 'source_event_id', p_source_event_id)
  );
$$;

GRANT EXECUTE ON FUNCTION public.lookup_insurance_recon_source_event(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_insurance_recon_unresolved_exceptions(p_match_key text DEFAULT NULL)
RETURNS SETOF public.insurance_recon_events
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT e.*
  FROM public.insurance_recon_events e
  WHERE e.event_type = 'exception'
    AND COALESCE(e.excluded_from_post, false) = true
    AND e.effective_status = 'active'
    AND public.insurance_recon_event_is_operational(e.source_event_id)
    AND (p_match_key IS NULL OR e.match_key = nullif(btrim(p_match_key), ''))
  ORDER BY e.ingested_at DESC;
$$;

GRANT EXECUTE ON FUNCTION public.list_insurance_recon_unresolved_exceptions(text) TO authenticated, service_role;