-- BODYSHOP-INS-RECON-001 W3c / DBL-0114 — OAuth refresh tokens (hash storage, rotation, audit).
-- ROLLBACK: drop functions/tables (revokes all Dot sessions).

CREATE TABLE IF NOT EXISTS public.insurance_recon_oauth_refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  client_id text NOT NULL,
  redirect_uri text,
  scope text NOT NULL DEFAULT 'insurance_recon:ingest offline_access',
  resource text,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by_id uuid REFERENCES public.insurance_recon_oauth_refresh_tokens (id) ON DELETE SET NULL,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_insurance_recon_oauth_refresh_active
  ON public.insurance_recon_oauth_refresh_tokens (client_id, expires_at DESC)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.insurance_recon_oauth_consumed_codes (
  code_jti text PRIMARY KEY,
  consumed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.insurance_recon_oauth_audit (
  id bigserial PRIMARY KEY,
  event text NOT NULL,
  client_id text,
  grant_type text,
  error_code text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_insurance_recon_oauth_audit_created
  ON public.insurance_recon_oauth_audit (created_at DESC);

COMMENT ON TABLE public.insurance_recon_oauth_refresh_tokens IS
  'BODYSHOP-INS-RECON-001 W3c: hashed refresh tokens for Dot MCP OAuth (service_role only).';
COMMENT ON TABLE public.insurance_recon_oauth_audit IS
  'OAuth audit trail — no secrets or token values.';

ALTER TABLE public.insurance_recon_oauth_refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_recon_oauth_consumed_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_recon_oauth_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.insurance_recon_oauth_refresh_tokens FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.insurance_recon_oauth_consumed_codes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.insurance_recon_oauth_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.insurance_recon_oauth_refresh_tokens TO service_role;
GRANT ALL ON public.insurance_recon_oauth_consumed_codes TO service_role;
GRANT ALL ON public.insurance_recon_oauth_audit TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.insurance_recon_oauth_audit_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.insurance_recon_oauth_audit_log(
  p_event text,
  p_client_id text DEFAULT NULL,
  p_grant_type text DEFAULT NULL,
  p_error_code text DEFAULT NULL,
  p_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  INSERT INTO public.insurance_recon_oauth_audit (event, client_id, grant_type, error_code, meta)
  VALUES (
    left(btrim(COALESCE(p_event, '')), 64),
    nullif(left(btrim(COALESCE(p_client_id, '')), 128), ''),
    nullif(left(btrim(COALESCE(p_grant_type, '')), 32), ''),
    nullif(left(btrim(COALESCE(p_error_code, '')), 64), ''),
    COALESCE(p_meta, '{}'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_oauth_insert_refresh_token(
  p_token_hash text,
  p_client_id text,
  p_redirect_uri text,
  p_scope text,
  p_resource text,
  p_expires_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF nullif(btrim(p_token_hash), '') IS NULL OR nullif(btrim(p_client_id), '') IS NULL THEN
    RAISE EXCEPTION 'invalid refresh token insert' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.insurance_recon_oauth_refresh_tokens (
    token_hash, client_id, redirect_uri, scope, resource, expires_at
  ) VALUES (
    btrim(p_token_hash),
    btrim(p_client_id),
    nullif(btrim(COALESCE(p_redirect_uri, '')), ''),
    COALESCE(nullif(btrim(COALESCE(p_scope, '')), ''), 'insurance_recon:ingest offline_access'),
    nullif(btrim(COALESCE(p_resource, '')), ''),
    p_expires_at
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_oauth_rotate_refresh_token(
  p_old_token_hash text,
  p_new_token_hash text,
  p_client_id text,
  p_scope text,
  p_resource text,
  p_new_expires_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_old public.insurance_recon_oauth_refresh_tokens%ROWTYPE;
  v_new_id uuid;
BEGIN
  IF nullif(btrim(p_old_token_hash), '') IS NULL
    OR nullif(btrim(p_new_token_hash), '') IS NULL
    OR nullif(btrim(p_client_id), '') IS NULL
  THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_request');
  END IF;

  SELECT * INTO v_old
  FROM public.insurance_recon_oauth_refresh_tokens
  WHERE token_hash = btrim(p_old_token_hash)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_grant');
  END IF;

  IF v_old.client_id <> btrim(p_client_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_grant');
  END IF;

  IF v_old.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_grant', 'reason', 'revoked');
  END IF;

  IF v_old.expires_at <= now() THEN
    UPDATE public.insurance_recon_oauth_refresh_tokens
      SET revoked_at = COALESCE(revoked_at, now())
      WHERE id = v_old.id;
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_grant', 'reason', 'expired');
  END IF;

  IF p_resource IS NOT NULL AND v_old.resource IS NOT NULL AND v_old.resource <> btrim(p_resource) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_grant', 'reason', 'resource_mismatch');
  END IF;

  INSERT INTO public.insurance_recon_oauth_refresh_tokens (
    token_hash, client_id, redirect_uri, scope, resource, expires_at
  ) VALUES (
    btrim(p_new_token_hash),
    v_old.client_id,
    v_old.redirect_uri,
    COALESCE(nullif(btrim(COALESCE(p_scope, '')), ''), v_old.scope),
    COALESCE(nullif(btrim(COALESCE(p_resource, '')), ''), v_old.resource),
    p_new_expires_at
  )
  RETURNING id INTO v_new_id;

  UPDATE public.insurance_recon_oauth_refresh_tokens
  SET
    revoked_at = now(),
    replaced_by_id = v_new_id,
    last_used_at = now()
  WHERE id = v_old.id;

  RETURN jsonb_build_object(
    'ok', true,
    'scope', COALESCE(nullif(btrim(COALESCE(p_scope, '')), ''), v_old.scope),
    'resource', COALESCE(nullif(btrim(COALESCE(p_resource, '')), ''), v_old.resource)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_oauth_consume_code_jti(p_jti text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF nullif(btrim(p_jti), '') IS NULL THEN
    RETURN false;
  END IF;
  BEGIN
    INSERT INTO public.insurance_recon_oauth_consumed_codes (code_jti) VALUES (btrim(p_jti));
    RETURN true;
  EXCEPTION WHEN unique_violation THEN
    RETURN false;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.insurance_recon_oauth_audit_log(text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insurance_recon_oauth_audit_log(text, text, text, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_oauth_insert_refresh_token(text, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insurance_recon_oauth_insert_refresh_token(text, text, text, text, text, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_oauth_rotate_refresh_token(text, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insurance_recon_oauth_rotate_refresh_token(text, text, text, text, text, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_oauth_consume_code_jti(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insurance_recon_oauth_consume_code_jti(text) TO service_role;

CREATE OR REPLACE FUNCTION public.get_insurance_recon_ingest_health()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_last_ingest timestamptz;
  v_today_count bigint;
  v_total_events bigint;
  v_needs_action bigint;
  v_last_refresh timestamptz;
  v_refresh_fail timestamptz;
  v_latest_event_id bigint;
  v_latest_error text;
BEGIN
  IF NOT public.insurance_recon_can_view() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT max(ingested_at)
    INTO v_last_ingest
  FROM public.insurance_recon_events e
  WHERE e.source_event_id NOT LIKE 'w1-smoke%'
    AND e.source_event_id NOT LIKE 'w2-edge-smoke%'
    AND e.source_event_id NOT LIKE 'mcp-smoke%';

  SELECT max(id) INTO v_latest_event_id
  FROM public.insurance_recon_events e
  WHERE e.source_event_id NOT LIKE 'w1-smoke%'
    AND e.source_event_id NOT LIKE 'mcp-smoke%';

  SELECT count(*) INTO v_today_count
  FROM public.insurance_recon_events e
  WHERE e.ingested_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
    AND e.source_event_id NOT LIKE 'w1-smoke%'
    AND e.source_event_id NOT LIKE 'mcp-smoke%';

  SELECT count(*) INTO v_total_events
  FROM public.insurance_recon_events e
  WHERE e.source_event_id NOT LIKE 'w1-smoke%'
    AND e.source_event_id NOT LIKE 'mcp-smoke%';

  SELECT count(*) INTO v_needs_action
  FROM public.insurance_recon_claim_status cs
  WHERE cs.action_code IS NOT NULL AND cs.action_code <> 'OK';

  SELECT max(created_at) INTO v_last_refresh
  FROM public.insurance_recon_oauth_audit a
  WHERE a.event = 'token_refreshed';

  SELECT max(created_at) INTO v_refresh_fail
  FROM public.insurance_recon_oauth_audit a
  WHERE a.event = 'refresh_failed';

  SELECT a.error_code INTO v_latest_error
  FROM public.insurance_recon_oauth_audit a
  WHERE a.error_code IS NOT NULL
  ORDER BY a.created_at DESC
  LIMIT 1;

  RETURN jsonb_build_object(
    'mcp_oauth_last_refresh_at', v_last_refresh,
    'mcp_oauth_last_refresh_failed_at', v_refresh_fail,
    'last_api_ingest_at', v_last_ingest,
    'latest_event_id', v_latest_event_id,
    'events_ingested_today', v_today_count,
    'total_raw_events', v_total_events,
    'unique_claims_needs_action', v_needs_action,
    'latest_oauth_error_code', v_latest_error,
    'gmail_worker', jsonb_build_object('status', 'not_deployed', 'accounts', jsonb_build_array())
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_insurance_recon_ingest_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_insurance_recon_ingest_health() TO authenticated, service_role;