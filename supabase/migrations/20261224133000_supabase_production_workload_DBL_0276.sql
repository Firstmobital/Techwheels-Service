-- DBL-0276 — SUPABASE-001 production workload hardening (audit 14.62)
-- Root causes addressed (workloads, not global timeout/cron schedule band-aids):
--   • payment_inbox_list_dos full _payment_inbox_do_rows() scan on every UI poll
--   • payment_inbox_recon_tick draining up to 6 heavy recon jobs per minute
--   • ai_os_kick_runner('cron', true) every minute ignoring debounce and idle queue
--   • get_nav_badges fan-out (complaints + help + chat + task counts) every 60s per session
--   • bodyshop_floor_board candidate scan without partial index
-- Rollback: supabase/sql_checks/rollback/20261224133000_supabase_production_workload_rollback_DBL_0276.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.supabase_production_workload_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261224-dbl-0276';
$$;

-- ── Payment Inbox DO list: server cache (refreshed by payment_inbox_sync_tick) ──

CREATE TABLE IF NOT EXISTS public.payment_inbox_do_list_cache (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  refreshed_at timestamptz NOT NULL DEFAULT 'epoch'::timestamptz,
  rows jsonb NOT NULL DEFAULT '[]'::jsonb
);
ALTER TABLE public.payment_inbox_do_list_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.payment_inbox_do_list_cache FROM PUBLIC, anon, authenticated;

INSERT INTO public.payment_inbox_do_list_cache (id, refreshed_at, rows)
VALUES (1, 'epoch'::timestamptz, '[]'::jsonb)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public._payment_inbox_refresh_do_list_cache()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
SET row_security TO 'off'
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  SELECT coalesce(
    jsonb_agg(
      to_jsonb(d) || jsonb_build_object(
        'job_card_no', c.job_card_no,
        'customer_name', c.customer_name,
        'reg_number', c.reg_number
      )
      ORDER BY d.mail_at DESC, d.event_id DESC
    ),
    '[]'::jsonb
  )
  INTO v_rows
  FROM public._payment_inbox_do_rows() d
  LEFT JOIN public.bodyshop_repair_cards c ON c.id = d.card_id;

  UPDATE public.payment_inbox_do_list_cache
  SET refreshed_at = now(), rows = v_rows
  WHERE id = 1;
END;
$$;
REVOKE ALL ON FUNCTION public._payment_inbox_refresh_do_list_cache() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.payment_inbox_list_dos(
  p_state text DEFAULT 'to_apply',
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_include_aggregates boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
DECLARE
  v_q text := lower(nullif(btrim(p_search), ''));
  v jsonb;
  v_cache public.payment_inbox_do_list_cache%ROWTYPE;
  v_use_cache boolean := false;
  v_lim integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_off integer := greatest(coalesce(p_offset, 0), 0);
BEGIN
  PERFORM public._payment_inbox_require(false);

  SELECT * INTO v_cache FROM public.payment_inbox_do_list_cache WHERE id = 1;
  v_use_cache := v_q IS NULL
    AND v_cache.refreshed_at > now() - interval '3 minutes'
    AND jsonb_typeof(v_cache.rows) = 'array';

  IF v_use_cache THEN
    WITH base AS (
      SELECT value AS row
      FROM jsonb_array_elements(v_cache.rows)
      WHERE p_state = 'all' OR (value ->> 'state') = p_state
    ),
    filtered AS (
      SELECT * FROM base
    ),
    pg AS (
      SELECT row
      FROM filtered
      ORDER BY (row ->> 'mail_at') DESC, (row ->> 'event_id') DESC
      OFFSET v_off
      LIMIT v_lim
    )
    SELECT jsonb_build_object(
      'can_modify', public.accounts_can_modify(),
      'total', CASE WHEN p_include_aggregates THEN (SELECT count(*)::bigint FROM filtered) ELSE NULL::bigint END,
      'counts', CASE WHEN p_include_aggregates THEN (
        SELECT coalesce(jsonb_object_agg(st, n), '{}'::jsonb)
        FROM (
          SELECT value ->> 'state' AS st, count(*)::bigint AS n
          FROM jsonb_array_elements(v_cache.rows) x(value)
          GROUP BY 1
        ) z
      ) ELSE NULL::jsonb END,
      'amounts', CASE WHEN p_include_aggregates THEN (
        SELECT coalesce(jsonb_object_agg(st, n), '{}'::jsonb)
        FROM (
          SELECT value ->> 'state' AS st, sum((value ->> 'amount')::numeric) AS n
          FROM jsonb_array_elements(v_cache.rows) x(value)
          GROUP BY 1
        ) z
      ) ELSE NULL::jsonb END,
      'last_mail_at', (
        SELECT max((value ->> 'mail_at')::timestamptz)
        FROM jsonb_array_elements(v_cache.rows) x(value)
      ),
      'rows', (
        SELECT coalesce(
          jsonb_agg(
            jsonb_build_object(
              'do_key', row ->> 'do_key',
              'event_id', (row ->> 'event_id')::bigint,
              'insurer', row ->> 'insurer',
              'claim_no', row ->> 'claim_no',
              'vehicle', row ->> 'vehicle',
              'amount', (row ->> 'amount')::numeric,
              'amount_tier', (row ->> 'amount_tier')::integer,
              'mail_at', row ->> 'mail_at',
              'subject', row ->> 'subject',
              'mail_url', row ->> 'mail_url',
              'mail_count', (row ->> 'mail_count')::integer,
              'match_score', (row ->> 'match_score')::integer,
              'action_id', nullif(row ->> 'action_id', '')::bigint,
              'state', row ->> 'state',
              'card', CASE
                WHEN nullif(row ->> 'card_id', '') IS NOT NULL
                THEN public._payment_inbox_card_json((row ->> 'card_id')::integer)
              END
            )
            ORDER BY (row ->> 'mail_at') DESC, (row ->> 'event_id') DESC
          ),
          '[]'::jsonb
        )
        FROM pg
      ),
      'cache', jsonb_build_object('hit', true, 'refreshed_at', v_cache.refreshed_at)
    ) INTO v;
    RETURN v;
  END IF;

  -- Fallback: live compute (search text or stale cache)
  WITH r AS MATERIALIZED (
    SELECT d.*, c.job_card_no, c.customer_name, c.reg_number
    FROM public._payment_inbox_do_rows() d
    LEFT JOIN public.bodyshop_repair_cards c ON c.id = d.card_id
  ), s AS (
    SELECT * FROM r
    WHERE v_q IS NULL
       OR position(v_q in lower(concat_ws(
            ' ', insurer, claim_no, claim_norm, vehicle, reg_norm, subject, amount,
            job_card_no, customer_name, reg_number))) > 0
  ), pg AS (
    SELECT * FROM s WHERE p_state = 'all' OR state = p_state
    ORDER BY mail_at DESC, event_id DESC
    LIMIT v_lim OFFSET v_off
  )
  SELECT jsonb_build_object(
    'can_modify', public.accounts_can_modify(),
    'total', CASE WHEN p_include_aggregates THEN (SELECT count(*)::bigint FROM s WHERE p_state = 'all' OR state = p_state) ELSE NULL::bigint END,
    'counts', CASE WHEN p_include_aggregates THEN (
      SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, count(*) n FROM s GROUP BY state) z
    ) ELSE NULL::jsonb END,
    'amounts', CASE WHEN p_include_aggregates THEN (
      SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, sum(amount) n FROM s GROUP BY state) z
    ) ELSE NULL::jsonb END,
    'last_mail_at', (SELECT max(mail_at) FROM r),
    'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'do_key', do_key, 'event_id', event_id, 'insurer', insurer, 'claim_no', claim_no, 'vehicle', vehicle,
        'amount', amount, 'amount_tier', amount_tier, 'mail_at', mail_at, 'subject', subject, 'mail_url', mail_url,
        'mail_count', mail_count, 'match_score', match_score, 'action_id', action_id, 'state', state,
        'card', CASE WHEN card_id IS NOT NULL THEN public._payment_inbox_card_json(card_id) END)
        ORDER BY mail_at DESC, event_id DESC), '[]'::jsonb) FROM pg),
    'cache', jsonb_build_object('hit', false)
  ) INTO v;
  RETURN v;
END;
$$;

-- Refresh DO cache at end of successful sync tick (same cadence as inbox feed).
CREATE OR REPLACE FUNCTION public.payment_inbox_sync_tick()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
DECLARE
  st public.payment_inbox_sync_state%ROWTYPE;
  r record;
  v_n integer := 0;
  v_max timestamptz;
  v_url text; v_key text; v_token text;
BEGIN
  SELECT * INTO st FROM public.payment_inbox_sync_state WHERE id = 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;

  IF st.request_id IS NOT NULL THEN
    SELECT h.status_code, h.content, h.error_msg, h.timed_out INTO r FROM net._http_response h WHERE h.id = st.request_id;
    IF NOT FOUND THEN
      IF st.requested_at > now() - interval '2 minutes' THEN RETURN; END IF;
      st.last_error := 'no answer from the sales Payment Inbox'; st.last_error_at := now();
    ELSIF r.status_code = 200 THEN
      BEGIN
        WITH src AS (
          SELECT * FROM jsonb_to_recordset(r.content::jsonb) AS x(
            id uuid, source text, method text, status text, reference_no text, source_ref text, amount numeric,
            received_at timestamptz, payer_name text, payer_vpa text, payer_phone text, masked_card text,
            card_network text, auth_code text, terminal_id text, updated_at timestamptz)
        ), up AS (
          INSERT INTO public.payment_inbox_payments AS p (id, source, method, inbox_status, reference_no, source_ref, amount,
            received_at, payer_name, payer_vpa, payer_phone, masked_card, card_network, auth_code, terminal_id, inbox_updated_at)
          SELECT id, source, method, status, reference_no, source_ref, amount, received_at, payer_name, payer_vpa,
                 payer_phone, masked_card, card_network, auth_code, terminal_id, updated_at
            FROM src
          ON CONFLICT (id) DO UPDATE SET
            source = excluded.source, method = excluded.method, inbox_status = excluded.inbox_status,
            reference_no = excluded.reference_no, source_ref = excluded.source_ref, amount = excluded.amount,
            received_at = excluded.received_at, payer_name = excluded.payer_name, payer_vpa = excluded.payer_vpa,
            payer_phone = excluded.payer_phone, masked_card = excluded.masked_card, card_network = excluded.card_network,
            auth_code = excluded.auth_code, terminal_id = excluded.terminal_id,
            inbox_updated_at = excluded.inbox_updated_at, synced_at = now()
          WHERE p.inbox_updated_at IS DISTINCT FROM excluded.inbox_updated_at
        )
        SELECT count(*), max(updated_at) INTO v_n, v_max FROM src;
        st.cursor_at := CASE WHEN v_max IS NULL THEN st.cursor_at
                             WHEN v_n >= 1000 THEN v_max
                             ELSE greatest(st.cursor_at, v_max - interval '2 minutes') END;
        st.last_ok_at := now(); st.last_error := NULL; st.last_error_at := NULL;
      EXCEPTION WHEN others THEN
        st.last_error := left('could not save: ' || SQLERRM, 300); st.last_error_at := now();
      END;
    ELSE
      st.last_error := left(coalesce(r.error_msg, 'sales Payment Inbox answered ' || coalesce(r.status_code::text, 'nothing')), 300);
      st.last_error_at := now();
    END IF;
  END IF;

  SELECT max(decrypted_secret) FILTER (WHERE name = 'payment_inbox_url'),
         max(decrypted_secret) FILTER (WHERE name = 'payment_inbox_apikey'),
         max(decrypted_secret) FILTER (WHERE name = 'payment_inbox_token')
    INTO v_url, v_key, v_token
    FROM vault.decrypted_secrets WHERE name IN ('payment_inbox_url', 'payment_inbox_apikey', 'payment_inbox_token');

  st.request_id := net.http_post(
    url := v_url || '/rest/v1/rpc/crm_service_upi_card_feed',
    body := jsonb_build_object('p_token', v_token, 'p_updated_since', st.cursor_at),
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_key),
    timeout_milliseconds := 15000);

  UPDATE public.payment_inbox_sync_state SET
    cursor_at = st.cursor_at, request_id = st.request_id, requested_at = now(),
    last_ok_at = st.last_ok_at, last_error = st.last_error, last_error_at = st.last_error_at
  WHERE id = 1;

  BEGIN
    PERFORM public._payment_inbox_refresh_do_list_cache();
  EXCEPTION WHEN others THEN
    RAISE WARNING 'payment_inbox_do_list_cache refresh failed: %', SQLERRM;
  END;
END;
$$;

-- ── Payment inbox recon: one card per tick, skip when queue empty ─────────────

CREATE OR REPLACE PROCEDURE public.payment_inbox_recon_tick()
LANGUAGE plpgsql
AS $$
DECLARE
  v_card integer;
  v_at timestamptz;
  v_err text;
  n integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.payment_inbox_recon_queue WHERE attempts < 5 LIMIT 1) THEN
    RETURN;
  END IF;

  LOOP
    n := n + 1;
    SELECT x.repair_card_id, x.requested_at INTO v_card, v_at
    FROM public.payment_inbox_recon_queue x
    WHERE x.attempts < 5
    ORDER BY x.attempts, x.requested_at
    LIMIT 1;
    EXIT WHEN v_card IS NULL;
    v_err := NULL;
    BEGIN
      PERFORM public.bodyshop_insurance_recon_schedule_card_recon(v_card, NULL, true);
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 300);
    END;
    IF v_err IS NULL THEN
      DELETE FROM public.payment_inbox_recon_queue
      WHERE repair_card_id = v_card AND requested_at = v_at;
    ELSE
      UPDATE public.payment_inbox_recon_queue
      SET attempts = attempts + 1, last_error = v_err
      WHERE repair_card_id = v_card;
    END IF;
    COMMIT;
    EXIT WHEN n >= 1 OR v_err IS NOT NULL;
  END LOOP;
END;
$$;

-- ── AI OS cron: recover stale + kick only when work exists (debounced) ───────

CREATE OR REPLACE FUNCTION public.ai_os_cron_runner_tick()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
BEGIN
  BEGIN
    PERFORM public.ai_os_runner_recover_stale(120);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'ai_os_runner_recover_stale: %', SQLERRM;
  END;

  IF NOT coalesce((SELECT s.execution_enabled FROM public.ai_os_settings s WHERE id = 1), false) THEN
    RETURN;
  END IF;

  IF NOT (
    EXISTS (
      SELECT 1 FROM public.ai_os_tasks t
      WHERE t.status IN ('queued', 'running')
      LIMIT 1
    )
    OR EXISTS (
      SELECT 1 FROM public.ai_os_workflow_runs r
      WHERE r.status IN ('queued', 'running')
      LIMIT 1
    )
    OR EXISTS (
      SELECT 1 FROM public.ai_os_events e
      WHERE e.created_at > now() - interval '2 minutes'
      LIMIT 1
    )
  ) THEN
    RETURN;
  END IF;

  PERFORM public.ai_os_kick_runner('cron', false);
END;
$$;
REVOKE ALL ON FUNCTION public.ai_os_cron_runner_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_cron_runner_tick() TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(j.jobid)
    FROM cron.job j
    WHERE j.jobname = 'ai-os-runner-tick';
    PERFORM cron.schedule(
      'ai-os-runner-tick',
      '* * * * *',
      $cron$SELECT public.ai_os_cron_runner_tick();$cron$
    );
  END IF;
END $$;

-- ── Nav badges: per-user 55s TTL (matches ~60s client poll) ───────────────────

CREATE TABLE IF NOT EXISTS public.nav_badges_cache (
  user_id uuid PRIMARY KEY,
  payload jsonb NOT NULL,
  refreshed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.nav_badges_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.nav_badges_cache FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_nav_badges()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cached jsonb;
  v_complaints integer := 0;
  v_help integer := 0;
  v_chat integer := 0;
  v_tasks jsonb := jsonb_build_object('my_open', 0, 'verify_queue', 0, 'overdue_my', 0, 'badge', 0);
  v_out jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('notifications', 0, 'complaints', 0, 'help_tickets', 0, 'chat', 0, 'tasks', v_tasks);
  END IF;

  SELECT c.payload INTO v_cached
  FROM public.nav_badges_cache c
  WHERE c.user_id = v_uid
    AND c.refreshed_at > now() - interval '55 seconds';
  IF v_cached IS NOT NULL THEN
    RETURN v_cached;
  END IF;

  BEGIN v_complaints := COALESCE(public.get_unread_complaint_notification_count(), 0);
  EXCEPTION WHEN OTHERS THEN v_complaints := 0; END;

  BEGIN v_help := COALESCE(public.get_unread_help_ticket_notification_count(), 0);
  EXCEPTION WHEN OTHERS THEN v_help := 0; END;

  IF public.is_admin() OR public.has_module_view('chat') OR public.has_module_modify('chat') THEN
    BEGIN v_chat := COALESCE(public.advisor_chat_unread_count(), 0);
    EXCEPTION WHEN OTHERS THEN v_chat := 0; END;
  END IF;

  BEGIN v_tasks := COALESCE(public.staff_task_nav_counts(), v_tasks);
  EXCEPTION WHEN OTHERS THEN NULL; END;

  v_out := jsonb_build_object(
    'notifications', v_complaints + v_help,
    'complaints', v_complaints,
    'help_tickets', v_help,
    'chat', v_chat,
    'tasks', v_tasks
  );

  INSERT INTO public.nav_badges_cache (user_id, payload, refreshed_at)
  VALUES (v_uid, v_out, now())
  ON CONFLICT (user_id) DO UPDATE
  SET payload = EXCLUDED.payload, refreshed_at = EXCLUDED.refreshed_at;

  RETURN v_out;
END;
$$;

-- ── Floor board candidate index ─────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS idx_bodyshop_repair_cards_active_step_floor
  ON public.bodyshop_repair_cards (overall_status, step, id)
  WHERE overall_status = 'active';

CREATE INDEX IF NOT EXISTS idx_bodyshop_step_moves_floor_day
  ON public.bodyshop_step_moves (repair_card_id, from_step, to_step, created_at DESC);

DROP FUNCTION IF EXISTS public.payment_inbox_list_dos(text, text, integer, integer);

-- Prime DO cache once after deploy.
SELECT public._payment_inbox_refresh_do_list_cache();

COMMIT;