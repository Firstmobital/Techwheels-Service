-- DBL-0111 checks
SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'insurance_recon_settlement_utr_hits'
) AS has_utr_hits_fn;

SELECT jsonb_typeof(public.insurance_recon_settlement_utr_hits(NULL)) = 'array' AS utr_null_is_array;