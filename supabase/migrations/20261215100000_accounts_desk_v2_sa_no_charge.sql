-- Accounts desk v2 — Phase 3: the Service Advisor screen shows the No-charge reason of its ₹0 job cards.
--
-- The SA picks the reason at Mark Done (accounts_set_no_charge, Phase 2). The SA cannot read
-- accounts_mechanical_invoices (Accounts RLS), so this returns just billed amount + reason for
-- the job cards on the SA's current page. Read-only; needs Service Advisor or Accounts access.
-- Apply after 20261214110000_accounts_desk_v2_rpcs.sql.

CREATE OR REPLACE FUNCTION public.service_advisor_no_charge_reasons(p_reception_entry_ids bigint[])
RETURNS TABLE(reception_entry_id bigint, billed_amount numeric, no_charge_reason public.accounts_no_charge_reason)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF NOT (public.is_admin()
          OR public.has_module_view('service_advisor')
          OR public.has_module_modify('service_advisor')
          OR public.accounts_can_access()) THEN
    RAISE EXCEPTION 'permission denied: requires Service Advisor or Accounts access' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT inv.reception_entry_id, inv.billed_amount, inv.no_charge_reason
      FROM public.accounts_mechanical_invoices inv
     WHERE inv.reception_entry_id = ANY ((COALESCE(p_reception_entry_ids, ARRAY[]::bigint[]))[1:500]);
END;
$$;

REVOKE ALL ON FUNCTION public.service_advisor_no_charge_reasons(bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.service_advisor_no_charge_reasons(bigint[]) TO authenticated;
