-- DBL-0223. Speed up direct PostgREST reads of public.bodyshop_assignments.
-- The SELECT policy called ~10 SECURITY DEFINER SQL helpers per row (module
-- permission checks, dealer scope, and a repair-card EXISTS lookup per row),
-- costing ~7 ms/row (7 s for ~1,050 active rows). Row-independent checks are
-- now wrapped in (SELECT ...) so they run once per query as initPlans, and the
-- two row-dependent scope checks compare against arrays computed once per
-- query. Visible row sets are unchanged (checked on production for one user in
-- each of the 10 dealer-scope groups: 0 differences over all rows).
--
-- Rollback (previous policy text):
--   ALTER POLICY bodyshop_assignments_select_rbac_v2 ON public.bodyshop_assignments USING (
--     bodyshop_floor_full_editor() OR ((has_module_view('bodyshop_floor') OR has_module_modify('bodyshop_floor')
--       OR has_module_view('bodyshop_repair') OR has_module_modify('bodyshop_repair') OR has_module_view('bodyshop_tracker')
--       OR has_module_view('bodyshop_floor_work') OR has_module_modify('bodyshop_floor_work')
--       OR user_is_linked_bodyshop_floor_incharge())
--      AND (dealer_code_in_scope(dealer_code) OR bodyshop_job_card_in_dealer_scope(job_card_number))));
--   ALTER POLICY admin_unrestricted_all_ops_v1 ON public.bodyshop_assignments USING (is_admin()) WITH CHECK (is_admin());
--   then drop the two helper functions below.

-- Upper/trimmed in-scope dealer codes, same normalisation as dealer_code_in_scope().
CREATE OR REPLACE FUNCTION public.my_effective_dealer_codes_norm()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(array_agg(DISTINCT upper(btrim(coalesce(dc.code, '')))), '{}'::text[])
  FROM unnest(public.my_effective_dealer_codes()) AS dc(code);
$$;

-- Upper/trimmed job card numbers that bodyshop_job_card_in_dealer_scope() would accept.
CREATE OR REPLACE FUNCTION public.my_bodyshop_scope_job_cards_norm()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH s AS MATERIALIZED (SELECT public.my_effective_dealer_codes_norm() AS codes)
  SELECT coalesce(array_agg(DISTINCT upper(btrim(c.job_card_no))), '{}'::text[])
  FROM public.bodyshop_repair_cards c, s
  WHERE c.job_card_no IS NOT NULL
    AND (
      upper(btrim(split_part(coalesce(c.sa_employee_code, ''), '_', 1))) = ANY (s.codes)
      OR upper(btrim(split_part(coalesce(c.sa_employee_code, ''), '_', 2))) = ANY (s.codes)
    );
$$;

REVOKE ALL ON FUNCTION public.my_effective_dealer_codes_norm() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.my_bodyshop_scope_job_cards_norm() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_effective_dealer_codes_norm() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_bodyshop_scope_job_cards_norm() TO authenticated, service_role;

ALTER POLICY bodyshop_assignments_select_rbac_v2 ON public.bodyshop_assignments
  USING (
    (SELECT public.bodyshop_floor_full_editor())
    OR (
      (SELECT
        public.has_module_view('bodyshop_floor'::text)
        OR public.has_module_modify('bodyshop_floor'::text)
        OR public.has_module_view('bodyshop_repair'::text)
        OR public.has_module_modify('bodyshop_repair'::text)
        OR public.has_module_view('bodyshop_tracker'::text)
        OR public.has_module_view('bodyshop_floor_work'::text)
        OR public.has_module_modify('bodyshop_floor_work'::text)
        OR public.user_is_linked_bodyshop_floor_incharge())
      AND (
        upper(btrim(coalesce(dealer_code, ''))) = ANY ((SELECT public.my_effective_dealer_codes_norm())::text[])
        OR upper(btrim(coalesce(job_card_number, ''))) = ANY ((SELECT public.my_bodyshop_scope_job_cards_norm())::text[])
      )
    )
  );

ALTER POLICY admin_unrestricted_all_ops_v1 ON public.bodyshop_assignments
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));
