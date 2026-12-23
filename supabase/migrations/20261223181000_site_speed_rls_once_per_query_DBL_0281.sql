-- DBL-0281 — Site speed 2/2: row security asked "is this user an admin / does the user have this module" again for every row.
-- Parts consumption took 9.2 s for 18,945 rows. (SELECT fn()) makes Postgres ask once per query.
-- Same functions, same logic, same rows for every user: only the evaluation changes. Policies already written that way are left alone.
-- Only STABLE yes/no functions whose answer does not depend on the row are wrapped. Safe to run again.
-- Rollback: supabase/sql_checks/rollback/20261223180000_site_speed_rollback_DBL_0280_0281.sql
CREATE OR REPLACE FUNCTION pg_temp.once_per_query(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(p,
    '(?<!SELECT )(?<![.])\m(is_admin\(\)|insurance_recon_can_view\(\)|bodyshop_dashboard_can_view\(\)|bodyshop_dashboard_can_edit_ops\(\)|payroll_can_mutate_payroll\(\)|bodyshop_floor_can_view\(\)|bodyshop_floor_full_editor\(\)|has_module_(?:view|modify|delete)\(''[a-z_0-9]+''::text\))',
    '(SELECT \1)', 'g')
$$;

DO $mig$
DECLARE r record; q text; c text;
BEGIN
  PERFORM set_config('search_path', 'public', true);
  PERFORM set_config('lock_timeout', '3s', true);
  FOR r IN
    SELECT p.tablename, p.policyname, p.qual, p.with_check FROM pg_policies p
     WHERE p.schemaname = 'public' ORDER BY p.tablename, p.policyname
  LOOP
    q := pg_temp.once_per_query(r.qual);
    c := pg_temp.once_per_query(r.with_check);
    CONTINUE WHEN q IS NOT DISTINCT FROM r.qual AND c IS NOT DISTINCT FROM r.with_check;
    EXECUTE format('ALTER POLICY %I ON public.%I', r.policyname, r.tablename)
      || coalesce(' USING (' || q || ')', '') || coalesce(' WITH CHECK (' || c || ')', '');
  END LOOP;
END $mig$;
