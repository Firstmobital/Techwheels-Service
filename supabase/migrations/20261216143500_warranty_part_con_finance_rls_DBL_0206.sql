-- DBL-0206b: Align warranty_part_con_data RLS with finance-scoped warranty tables when
-- ACCOUNTS-002 helpers exist (20261125140000). No-op on databases without finance_data_read_allowed().
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.warranty_part_con_data') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'finance_data_read_allowed'
  ) THEN
    RETURN;
  END IF;

  DROP POLICY IF EXISTS p0_auth_select ON public.warranty_part_con_data;
  DROP POLICY IF EXISTS p0_auth_insert ON public.warranty_part_con_data;
  DROP POLICY IF EXISTS p0_auth_update ON public.warranty_part_con_data;
  DROP POLICY IF EXISTS p0_auth_delete ON public.warranty_part_con_data;

  DROP POLICY IF EXISTS finance_read ON public.warranty_part_con_data;
  CREATE POLICY finance_read ON public.warranty_part_con_data FOR SELECT TO authenticated
    USING ((SELECT public.finance_data_read_allowed()) AND ((SELECT public.finance_all_branches_access()) OR public.finance_location_key(coalesce(location, branch)) = ANY (COALESCE((SELECT public.finance_my_location_keys()), '{}'::text[]))));

  DROP POLICY IF EXISTS finance_insert ON public.warranty_part_con_data;
  CREATE POLICY finance_insert ON public.warranty_part_con_data FOR INSERT TO authenticated
    WITH CHECK ((SELECT public.finance_data_can_import()) AND ((SELECT public.finance_all_branches_access()) OR public.finance_location_key(coalesce(location, branch)) = ANY (COALESCE((SELECT public.finance_my_location_keys()), '{}'::text[]))));

  DROP POLICY IF EXISTS finance_update ON public.warranty_part_con_data;
  CREATE POLICY finance_update ON public.warranty_part_con_data FOR UPDATE TO authenticated
    USING ((SELECT public.finance_data_can_import()) AND ((SELECT public.finance_all_branches_access()) OR public.finance_location_key(coalesce(location, branch)) = ANY (COALESCE((SELECT public.finance_my_location_keys()), '{}'::text[]))))
    WITH CHECK ((SELECT public.finance_data_can_import()) AND ((SELECT public.finance_all_branches_access()) OR public.finance_location_key(coalesce(location, branch)) = ANY (COALESCE((SELECT public.finance_my_location_keys()), '{}'::text[]))));

  DROP POLICY IF EXISTS finance_delete ON public.warranty_part_con_data;
  CREATE POLICY finance_delete ON public.warranty_part_con_data FOR DELETE TO authenticated
    USING ((SELECT public.finance_data_can_delete()) AND ((SELECT public.finance_all_branches_access()) OR public.finance_location_key(coalesce(location, branch)) = ANY (COALESCE((SELECT public.finance_my_location_keys()), '{}'::text[]))));
END
$$;

COMMIT;