-- Accounts desk v2 — fix: the Mechanical SA dropdown lists only SAs who have job cards in the list.
--
-- The Mechanical list (accounts_mechanical_filtered) skips Mark-Done cases with no job card number,
-- but accounts_sa_options() did not, so an SA whose only Mark-Done case had no JC number appeared in
-- the dropdown with an empty list. Same function as in 20261213100000, plus the JC-number condition.
-- Read-only; grants are unchanged (CREATE OR REPLACE keeps them).

CREATE OR REPLACE FUNCTION public.accounts_sa_options()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_mech jsonb;
  v_bs jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label) ORDER BY lower(k.label)), '[]'::jsonb)
    INTO v_mech
    FROM (
      SELECT DISTINCT ON (g.key) g.key, g.label
        FROM (
          SELECT public.accounts_mechanical_sa_key(t.sa_employee_code, t.sa_display_name, t.sa_name) AS key,
                 btrim(COALESCE(t.sa_display_name, t.sa_name, '')) AS label,
                 t.last_at
            FROM (
              SELECT e.sa_employee_code, e.sa_display_name, e.sa_name, max(e.invoice_done_at) AS last_at
                FROM public.service_reception_entries e
               WHERE e.invoice_done_at IS NOT NULL
                 AND NULLIF(btrim(e.jc_number), '') IS NOT NULL
                 AND public.is_floor_incharge_service_type(e.service_type)
               GROUP BY 1, 2, 3
            ) t
        ) g
       WHERE g.key <> 'unknown'
       ORDER BY g.key, g.last_at DESC
    ) k;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', x.key, 'label', x.label) ORDER BY lower(x.label)), '[]'::jsonb)
    INTO v_bs
    FROM (
      SELECT DISTINCT ON (lower(btrim(c.sa_name))) 'name:' || lower(btrim(c.sa_name)) AS key, btrim(c.sa_name) AS label
        FROM public.bodyshop_settlements s
        JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
       WHERE NULLIF(btrim(COALESCE(c.sa_name, '')), '') IS NOT NULL
       ORDER BY lower(btrim(c.sa_name))
    ) x;

  RETURN jsonb_build_object('mechanical', v_mech, 'bodyshop', v_bs);
END;
$$;

REVOKE ALL ON FUNCTION public.accounts_sa_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounts_sa_options() TO authenticated;
