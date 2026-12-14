-- DBL-0218: Repair Tracker speed — row-independent policy checks evaluated once per query.
-- These policies call functions that take no row data (insurance_recon_can_view(), is_admin(),
-- can_view_bodyshop_surveyor_catalog()), but written bare Postgres runs them for every row. Wrapped in
-- (SELECT ...) Postgres runs them once per statement (initPlan). Same predicate, same rows visible, same
-- write checks. Measured on production as a staff user (rolled back):
--   bodyshop_mailbox_do (car screen DO email box)   1.85 s -> 0.02 s, same rows
--   settings_bodyshop_surveyors select (car screen)  0.69 s -> 0.004 s, same rows
--   bodyshop_step_data_problems (board tile)        3.3 s  -> 1.3 s, same 115 rows
-- No table, column or data change; only policy expressions.

ALTER POLICY insurance_recon_events_select ON public.insurance_recon_events
  USING ((SELECT public.insurance_recon_can_view()));
ALTER POLICY admin_unrestricted_all_ops_v1 ON public.insurance_recon_events
  USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));

ALTER POLICY insurance_recon_claim_status_select ON public.insurance_recon_claim_status
  USING ((SELECT public.insurance_recon_can_view()));
ALTER POLICY admin_unrestricted_all_ops_v1 ON public.insurance_recon_claim_status
  USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));

ALTER POLICY settings_bodyshop_surveyors_select_v10 ON public.settings_bodyshop_surveyors
  USING ((SELECT public.can_view_bodyshop_surveyor_catalog()));
ALTER POLICY admin_unrestricted_all_ops_v1 ON public.settings_bodyshop_surveyors
  USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
