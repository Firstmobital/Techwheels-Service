-- Rollback for DBL-0280 and DBL-0281. Neither changes data or access, so this only brings the slow behaviour back.
DROP INDEX IF EXISTS public.idx_sre_customer_norm_reg, public.idx_sre_owner_phone10, public.idx_brc_customer_norm_reg,
  public.idx_brc_customer_phone10, public.idx_post_feedback_bot_mode_created, public.idx_technician_assignments_job_card_number;
-- insurance_recon_mailbox_invoice_for_vrn: remove the line marked DBL-0280.

-- Policies: put the plain calls back (also unwraps policies that were already wrapped before; the access is the same).
DO $rb$
DECLARE r record; q text; c text;
  re text := '\( SELECT ((?:is_admin|insurance_recon_can_view|bodyshop_dashboard_can_view|bodyshop_dashboard_can_edit_ops|payroll_can_mutate_payroll|bodyshop_floor_can_view|bodyshop_floor_full_editor|has_module_view|has_module_modify|has_module_delete)\([^)]*\)) AS [a-z_]+\)';
BEGIN
  PERFORM set_config('search_path', 'public', true);
  PERFORM set_config('lock_timeout', '3s', true);
  FOR r IN SELECT tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public' LOOP
    q := regexp_replace(r.qual, re, '\1', 'g'); c := regexp_replace(r.with_check, re, '\1', 'g');
    CONTINUE WHEN q IS NOT DISTINCT FROM r.qual AND c IS NOT DISTINCT FROM r.with_check;
    EXECUTE format('ALTER POLICY %I ON public.%I', r.policyname, r.tablename)
      || coalesce(' USING (' || q || ')', '') || coalesce(' WITH CHECK (' || c || ')', '');
  END LOOP;
END $rb$;
