-- DBL-0260 checks: all must be true (read only).
SELECT 'advice worked out once' AS check_name, prosrc LIKE '%v_valid%' AS ok FROM pg_proc WHERE oid = 'public.bodyshop_recon_advised_components(text)'::regprocedure
UNION ALL SELECT 'underpost asks once', prosrc NOT LIKE '%bodyshop_recon_scoped_advice_target%' FROM pg_proc WHERE oid = 'public._bodyshop_insurance_recon_has_scoped_component_underpost(integer,text)'::regprocedure
UNION ALL SELECT 'batch stops at limit', prosrc LIKE '%EXIT WHEN cardinality(v_cards) >= v_lim%' FROM pg_proc WHERE oid = 'public.insurance_recon_auto_apply_post_missing_batch(integer,integer)'::regprocedure
UNION ALL SELECT 'still security definer', bool_and(prosecdef) FROM pg_proc WHERE oid IN ('public.bodyshop_recon_advised_components(text)'::regprocedure, 'public._bodyshop_insurance_recon_has_scoped_component_underpost(integer,text)'::regprocedure, 'public.insurance_recon_auto_apply_post_missing_batch(integer,integer)'::regprocedure);
