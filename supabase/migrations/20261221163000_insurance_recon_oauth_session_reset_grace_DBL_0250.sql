-- DBL-0250: OAuth reliability — single active refresh family per client, concurrent-refresh grace, honest health.

CREATE TABLE IF NOT EXISTS public.insurance_recon_oauth_refresh_rotation_grace (
  old_token_hash text PRIMARY KEY,
  new_refresh_token text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.insurance_recon_oauth_refresh_rotation_grace IS
  'W3c OAuth: short-lived plaintext refresh for idempotent parallel rotation (service_role only; auto-expires).';

ALTER TABLE public.insurance_recon_oauth_refresh_rotation_grace ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.insurance_recon_oauth_refresh_rotation_grace FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.insurance_recon_oauth_refresh_rotation_grace TO service_role;

CREATE INDEX IF NOT EXISTS idx_insurance_recon_oauth_rotation_grace_expires
  ON public.insurance_recon_oauth_refresh_rotation_grace (expires_at);

CREATE OR REPLACE FUNCTION public.insurance_recon_oauth_revoke_other_refresh_tokens(
  p_client_id text,
  p_keep_token_hash text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_revoked integer;
BEGIN
  IF nullif(btrim(p_client_id), '') IS NULL THEN
    RETURN 0;
  END IF;
  UPDATE public.insurance_recon_oauth_refresh_tokens t
  SET revoked_at = COALESCE(t.revoked_at, now())
  WHERE t.client_id = btrim(p_client_id)
    AND t.revoked_at IS NULL
    AND (p_keep_token_hash IS NULL OR t.token_hash <> btrim(p_keep_token_hash));
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  RETURN v_revoked;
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
  v_revoked integer;
BEGIN
  IF nullif(btrim(p_token_hash), '') IS NULL OR nullif(btrim(p_client_id), '') IS NULL THEN
    RAISE EXCEPTION 'invalid refresh token insert' USING ERRCODE = '23514';
  END IF;

  PERFORM public.insurance_recon_oauth_revoke_other_refresh_tokens(btrim(p_client_id), btrim(p_token_hash));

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

  DELETE FROM public.insurance_recon_oauth_refresh_rotation_grace g
  WHERE g.expires_at < now();

  RETURN v_id;
END;
$$;

DROP FUNCTION IF EXISTS public.insurance_recon_oauth_rotate_refresh_token(text, text, text, text, text, timestamptz);

CREATE OR REPLACE FUNCTION public.insurance_recon_oauth_rotate_refresh_token(
  p_old_token_hash text,
  p_new_token_hash text,
  p_client_id text,
  p_scope text,
  p_resource text,
  p_new_expires_at timestamptz,
  p_new_token_plaintext text DEFAULT NULL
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
  v_replacement public.insurance_recon_oauth_refresh_tokens%ROWTYPE;
  v_grace_plain text;
  v_grace_interval constant interval := interval '120 seconds';
BEGIN
  IF nullif(btrim(p_old_token_hash), '') IS NULL
    OR nullif(btrim(p_new_token_hash), '') IS NULL
    OR nullif(btrim(p_client_id), '') IS NULL
  THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_request');
  END IF;

  PERFORM pg_advisory_xact_lock(874211, abs(hashtext('insurance_recon_oauth:' || btrim(p_client_id))));

  DELETE FROM public.insurance_recon_oauth_refresh_rotation_grace g WHERE g.expires_at < now();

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
    IF v_old.replaced_by_id IS NOT NULL AND v_old.revoked_at > now() - v_grace_interval THEN
      SELECT g.new_refresh_token INTO v_grace_plain
      FROM public.insurance_recon_oauth_refresh_rotation_grace g
      WHERE g.old_token_hash = btrim(p_old_token_hash)
        AND g.expires_at > now()
      LIMIT 1;

      IF v_grace_plain IS NOT NULL THEN
        SELECT * INTO v_replacement
        FROM public.insurance_recon_oauth_refresh_tokens t
        WHERE t.id = v_old.replaced_by_id;

        IF FOUND AND v_replacement.revoked_at IS NULL AND v_replacement.expires_at > now() THEN
          RETURN jsonb_build_object(
            'ok', true,
            'grace_reuse', true,
            'scope', v_replacement.scope,
            'resource', v_replacement.resource,
            'refresh_token_plaintext', v_grace_plain
          );
        END IF;
      END IF;
    END IF;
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

  IF nullif(btrim(COALESCE(p_new_token_plaintext, '')), '') IS NOT NULL THEN
    INSERT INTO public.insurance_recon_oauth_refresh_rotation_grace (
      old_token_hash, new_refresh_token, expires_at
    ) VALUES (
      btrim(p_old_token_hash),
      btrim(p_new_token_plaintext),
      now() + v_grace_interval
    )
    ON CONFLICT (old_token_hash) DO UPDATE SET
      new_refresh_token = EXCLUDED.new_refresh_token,
      expires_at = EXCLUDED.expires_at,
      created_at = now();
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'scope', COALESCE(nullif(btrim(COALESCE(p_scope, '')), ''), v_old.scope),
    'resource', COALESCE(nullif(btrim(COALESCE(p_resource, '')), ''), v_old.resource)
  );
END;
$$;

-- Production hygiene: keep only the newest unrevoked refresh head per Dot client.
WITH keep AS (
  SELECT id
  FROM public.insurance_recon_oauth_refresh_tokens
  WHERE client_id = 'techwheels-dot-ingest'
    AND revoked_at IS NULL
  ORDER BY COALESCE(last_used_at, issued_at) DESC, issued_at DESC
  LIMIT 1
)
UPDATE public.insurance_recon_oauth_refresh_tokens t
SET revoked_at = COALESCE(t.revoked_at, now())
WHERE t.client_id = 'techwheels-dot-ingest'
  AND t.revoked_at IS NULL
  AND t.id NOT IN (SELECT id FROM keep);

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
  v_c30 bigint; v_c1h bigint; v_c6h bigint; v_c24h bigint;
  v_email_missing bigint;
  v_email_date_only bigint;
  v_email_instant bigint;
  v_since constant timestamptz := timestamptz '2026-03-01 00:00:00+05:30';
  v_health jsonb;
  v_last_auth_issue timestamptz;
  v_last_authorize timestamptz;
  v_refresh_fail_reason text;
  v_unrevoked_refresh bigint;
  v_expected_refresh_min constant int := 15;
  v_refresh_stale_min constant int := 30;
  v_ingest_recent_min constant int := 45;
  v_schedule_stall_min constant int := 30;
  v_refresh_is_recent boolean;
  v_fail_after_refresh boolean;
  v_oauth_session text;
  v_ingest_execution text;
  v_auth_issue_after_refresh boolean;
BEGIN
  IF NOT public.insurance_recon_can_view() AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT max(ingested_at) INTO v_last_ingest
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT max(id) INTO v_latest_event_id
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT count(*) INTO v_today_count
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.ingested_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata');

  SELECT count(*) INTO v_total_events
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT count(*) FILTER (WHERE ingested_at > now() - interval '30 minutes'),
    count(*) FILTER (WHERE ingested_at > now() - interval '1 hour'),
    count(*) FILTER (WHERE ingested_at > now() - interval '6 hours'),
    count(*) FILTER (WHERE ingested_at > now() - interval '24 hours')
  INTO v_c30, v_c1h, v_c6h, v_c24h
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT
    count(*) FILTER (
      WHERE e.event_type IN ('payment_advisory', 'insurance_do')
        AND NOT e.excluded_from_post
        AND (e.source_email_received_at IS NULL OR e.email_received_precision = 'unknown')
    ),
    count(*) FILTER (WHERE e.email_received_precision = 'instant'),
    count(*) FILTER (WHERE e.email_received_precision = 'date_only')
  INTO v_email_missing, v_email_instant, v_email_date_only
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.ingested_at >= v_since;

  SELECT count(*) INTO v_needs_action
  FROM public.insurance_recon_claim_status cs
  WHERE cs.action_code IS NOT NULL AND cs.action_code <> 'OK';

  SELECT max(created_at) INTO v_last_refresh
  FROM public.insurance_recon_oauth_audit a WHERE a.event = 'token_refreshed';

  SELECT max(created_at) INTO v_refresh_fail
  FROM public.insurance_recon_oauth_audit a WHERE a.event = 'refresh_failed';

  SELECT a.error_code INTO v_latest_error
  FROM public.insurance_recon_oauth_audit a
  WHERE a.error_code IS NOT NULL
  ORDER BY a.created_at DESC LIMIT 1;

  SELECT max(created_at) INTO v_last_auth_issue
  FROM public.insurance_recon_oauth_audit a
  WHERE a.event = 'token_issued' AND a.grant_type = 'authorization_code';

  SELECT max(created_at) INTO v_last_authorize
  FROM public.insurance_recon_oauth_audit a
  WHERE a.event = 'authorize_approved';

  SELECT nullif(btrim(a.meta->>'reason'), '')
  INTO v_refresh_fail_reason
  FROM public.insurance_recon_oauth_audit a
  WHERE a.event = 'refresh_failed'
  ORDER BY a.created_at DESC
  LIMIT 1;

  SELECT count(*) INTO v_unrevoked_refresh
  FROM public.insurance_recon_oauth_refresh_tokens t
  WHERE t.client_id = 'techwheels-dot-ingest' AND t.revoked_at IS NULL;

  v_refresh_is_recent := v_last_refresh IS NOT NULL
    AND v_last_refresh > now() - make_interval(mins => v_refresh_stale_min);

  v_fail_after_refresh := v_refresh_fail IS NOT NULL
    AND (v_last_refresh IS NULL OR v_refresh_fail > v_last_refresh)
    AND (v_last_auth_issue IS NULL OR v_last_auth_issue <= v_refresh_fail);

  v_auth_issue_after_refresh := v_last_auth_issue IS NOT NULL
    AND (v_last_refresh IS NULL OR v_last_auth_issue > v_last_refresh);

  IF v_unrevoked_refresh > 1 THEN
    v_oauth_session := 'multiple_active_sessions';
  ELSIF v_fail_after_refresh THEN
    v_oauth_session := 'authorization_required';
  ELSIF v_auth_issue_after_refresh
    AND (v_last_refresh IS NULL OR v_last_refresh < v_last_auth_issue) THEN
    IF now() - v_last_auth_issue < make_interval(mins => v_expected_refresh_min + 5) THEN
      v_oauth_session := 'newly_authorized_unverified';
    ELSE
      v_oauth_session := 'authorization_required';
    END IF;
  ELSIF v_refresh_is_recent THEN
    v_oauth_session := 'refresh_current';
  ELSIF v_last_refresh IS NOT NULL AND NOT v_refresh_is_recent THEN
    v_oauth_session := 'refresh_stale';
  ELSE
    v_oauth_session := 'authorization_required';
  END IF;

  IF v_last_ingest IS NULL THEN
    v_ingest_execution := 'unknown';
  ELSIF v_last_ingest > now() - make_interval(mins => v_ingest_recent_min)
    OR v_c30 > 0 OR v_c1h > 0 THEN
    v_ingest_execution := 'ingesting_recently';
  ELSIF v_oauth_session = 'refresh_current'
    AND v_last_ingest > now() - interval '6 hours' THEN
    v_ingest_execution := 'idle_no_recent_ingest';
  ELSIF NOT v_refresh_is_recent
    OR v_fail_after_refresh
    OR v_oauth_session IN (
      'authorization_required',
      'refresh_stale',
      'newly_authorized_unverified',
      'multiple_active_sessions'
    )
    OR v_last_ingest < now() - make_interval(mins => v_schedule_stall_min) THEN
    v_ingest_execution := 'schedule_interrupted';
  ELSE
    v_ingest_execution := 'idle_no_recent_ingest';
  END IF;

  v_health := jsonb_build_object(
    'mcp_oauth_last_refresh_at', v_last_refresh,
    'mcp_oauth_last_refresh_failed_at', v_refresh_fail,
    'mcp_oauth_last_token_issued_at', v_last_auth_issue,
    'mcp_oauth_last_authorize_at', v_last_authorize,
    'mcp_oauth_latest_refresh_failed_reason', v_refresh_fail_reason,
    'mcp_oauth_unrevoked_refresh_count', v_unrevoked_refresh,
    'mcp_oauth_expected_refresh_interval_minutes', v_expected_refresh_min,
    'mcp_oauth_refresh_stale_after_minutes', v_refresh_stale_min,
    'mcp_oauth_refresh_is_recent', v_refresh_is_recent,
    'mcp_oauth_session_state', v_oauth_session,
    'mcp_oauth_fail_after_last_refresh', v_fail_after_refresh,
    'ingest_schedule_stale_after_minutes', v_schedule_stall_min,
    'ingest_recent_activity_minutes', v_ingest_recent_min,
    'ingest_execution_state', v_ingest_execution,
    'last_api_ingest_at', v_last_ingest,
    'latest_event_id', v_latest_event_id,
    'events_ingested_today', v_today_count,
    'events_last_30m', v_c30,
    'events_last_1h', v_c1h,
    'events_last_6h', v_c6h,
    'events_last_24h', v_c24h,
    'total_raw_events', v_total_events,
    'unique_claims_needs_action', v_needs_action,
    'latest_oauth_error_code', v_latest_error,
    'ingestion_path', 'dot_mcp',
    'email_received_monitoring', jsonb_build_object(
      'since', '2026-03-01',
      'operational_missing_received_at', v_email_missing,
      'precision_instant', v_email_instant,
      'precision_date_only', v_email_date_only,
      'note', 'Missing does not block ingest. Verified corrections: email_received_correction_verified + evidence_ref on duplicate dotIngestEvent.'
    ),
    'email_received_progress', public.get_insurance_recon_email_received_progress(),
    'gmail_worker', jsonb_build_object(
      'status', 'not_required',
      'phase', 'C_deferred',
      'note', 'Dot reads Gmail and submits via MCP; no parallel Techwheels Gmail worker required.'
    )
  );
  RETURN v_health;
END;
$$;

COMMENT ON FUNCTION public.get_insurance_recon_ingest_health() IS
  'DBL-0250: OAuth health flags multiple_active_sessions; 0249 refresh_failed vs token_issued gate retained.';

REVOKE ALL ON FUNCTION public.insurance_recon_oauth_revoke_other_refresh_tokens(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insurance_recon_oauth_revoke_other_refresh_tokens(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_oauth_rotate_refresh_token(text, text, text, text, text, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insurance_recon_oauth_rotate_refresh_token(text, text, text, text, text, timestamptz, text) TO service_role;