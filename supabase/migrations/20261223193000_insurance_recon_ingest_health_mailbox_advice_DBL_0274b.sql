-- DBL-0274b: ingest health counters for mailbox advice not yet engine-validated.

BEGIN;

CREATE OR REPLACE FUNCTION public.get_insurance_recon_ingest_health()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $fn$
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
  v_mailbox_unvalidated bigint;
  v_ok_but_unvalidated bigint;
BEGIN
  IF NOT public.insurance_recon_can_view() AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_mailbox_unvalidated
  FROM public.insurance_recon_claim_status cs
  WHERE cs.repair_card_id IS NOT NULL
    AND public.insurance_recon_match_has_mailbox_advice_money_facts(cs.match_key)
    AND NOT public.bodyshop_recon_has_validated_payment_advice(cs.match_key);

  SELECT count(*) INTO v_ok_but_unvalidated
  FROM public.insurance_recon_claim_status cs
  WHERE cs.action_code = 'OK'
    AND public.insurance_recon_match_has_mailbox_advice_money_facts(cs.match_key)
    AND NOT public.bodyshop_recon_has_validated_payment_advice(cs.match_key);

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
  ELSIF v_mailbox_unvalidated > 0 OR v_ok_but_unvalidated > 0 THEN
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
    'mailbox_advice_unvalidated_linked', v_mailbox_unvalidated,
    'mailbox_advice_ok_but_unvalidated', v_ok_but_unvalidated,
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
$fn$;

COMMENT ON FUNCTION public.get_insurance_recon_ingest_health() IS
  'DBL-0274b: mailbox_advice_unvalidated_linked counters; DBL-0250 OAuth session gates retained.';

COMMIT;