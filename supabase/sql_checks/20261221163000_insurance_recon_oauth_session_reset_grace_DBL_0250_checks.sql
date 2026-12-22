-- DBL-0250 OAuth session reset + rotation grace checks
DO $$
DECLARE
  v_fn_oid oid;
  v_unrevoked bigint;
  v_grace_tbl regclass;
BEGIN
  SELECT p.oid INTO v_fn_oid
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'insurance_recon_oauth_rotate_refresh_token'
    AND pg_get_function_identity_arguments(p.oid) LIKE '%p_new_token_plaintext%';

  IF v_fn_oid IS NULL THEN
    RAISE EXCEPTION 'FAIL dbl0250 rotate_refresh_token missing p_new_token_plaintext overload';
  END IF;

  SELECT to_regclass('public.insurance_recon_oauth_refresh_rotation_grace') INTO v_grace_tbl;
  IF v_grace_tbl IS NULL THEN
    RAISE EXCEPTION 'FAIL dbl0250 rotation_grace table missing';
  END IF;

  SELECT count(*) INTO v_unrevoked
  FROM public.insurance_recon_oauth_refresh_tokens t
  WHERE t.client_id = 'techwheels-dot-ingest' AND t.revoked_at IS NULL;

  IF v_unrevoked > 1 THEN
    RAISE EXCEPTION 'FAIL dbl0250 expected <=1 unrevoked Dot refresh row after cleanup, got %', v_unrevoked;
  END IF;

  RAISE NOTICE 'PASS dbl0250 oauth session reset + grace';
END;
$$;