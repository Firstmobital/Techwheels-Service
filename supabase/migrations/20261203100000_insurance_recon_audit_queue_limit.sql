-- BODYSHOP-INS-RECON-001 — raise audit queue cap for Mar 2026+ mailbox history (read-only).

CREATE OR REPLACE FUNCTION public.list_bodyshop_insurance_recon_audit(
  p_since timestamptz DEFAULT NULL,
  p_insurer text DEFAULT NULL,
  p_action_code text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.insurance_recon_can_view() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.last_event_at DESC NULLS LAST)
    FROM (
      SELECT cs.*
      FROM public.insurance_recon_claim_status cs
      WHERE (p_action_code IS NULL OR cs.action_code = p_action_code)
        AND (p_since IS NULL OR cs.last_event_at >= p_since)
        AND (
          p_insurer IS NULL
          OR EXISTS (
            SELECT 1 FROM public.insurance_recon_events e
            WHERE e.match_key = cs.match_key
              AND e.insurer ILIKE '%' || btrim(p_insurer) || '%'
          )
        )
      LIMIT 5000
    ) t
  ), '[]'::jsonb);
END;
$$;

COMMENT ON FUNCTION public.list_bodyshop_insurance_recon_audit(timestamptz, text, text) IS
  'Mailbox recon queue; newest last_event_at first. Cap 5000 rows per call (BODYSHOP-INS-RECON-001).';