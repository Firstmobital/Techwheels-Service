-- DBL-0114 checks
SELECT EXISTS (
  SELECT 1 FROM information_schema.tables
  WHERE table_schema = 'public' AND table_name = 'insurance_recon_oauth_refresh_tokens'
) AS has_refresh_table;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'insurance_recon_oauth_rotate_refresh_token'
) AS has_rotate_fn;

-- Idempotent consume
SELECT public.insurance_recon_oauth_consume_code_jti('check-jti-smoke-0114') AS first_consume;
SELECT public.insurance_recon_oauth_consume_code_jti('check-jti-smoke-0114') AS second_consume_should_false;