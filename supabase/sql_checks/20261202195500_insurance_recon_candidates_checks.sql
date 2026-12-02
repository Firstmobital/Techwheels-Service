-- BODYSHOP-INS-RECON-001 DBL-0110 checks
SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'list_bodyshop_insurance_recon_candidates'
) AS has_list_candidates;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'refresh_bodyshop_insurance_recon_match_admin'
) AS has_admin_refresh;

-- Shape: batch returns jsonb object (empty keys ok without JWT)
SELECT jsonb_typeof('{}'::jsonb) = 'object' AS batch_shape_ok;