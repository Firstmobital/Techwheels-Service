-- DBL-0277 — Suspend insurance reconciliation automation in production (owner directive).
-- Stops: auto matching/posting, DO capture, cron workers, maintenance sweeps, background recon triggers.
-- Preserves: email ingest, raw events, deferred/pending queues, ledger data, authenticated manual RPCs.
-- Reactivation: explicit only — insurance_recon_reactivate_production_automation(text) + pre-set token in settings.
-- Rollback pointer: supabase/sql_checks/rollback/20261224140000_insurance_recon_automation_suspend_rollback_DBL_0277.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.insurance_recon_automation_suspension_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261224-dbl-0277';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_production_automation_suspended()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(
    (SELECT lower(btrim(s.value)) IN ('true', '1', 'yes', 'on')
     FROM public.insurance_recon_settings s
     WHERE s.key = 'production_automation_suspended'),
    false
  );
$$;

-- Automated paths: no JWT (cron/edge/triggers) or explicit worker flag.
CREATE OR REPLACE FUNCTION public.insurance_recon_automation_blocked()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT public.insurance_recon_production_automation_suspended()
    AND (
      auth.uid() IS NULL
      OR coalesce(current_setting('insurance_recon.automation_worker', true), '') = '1'
    );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_automation_suspend_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT jsonb_build_object(
    'revision', public.insurance_recon_automation_suspension_revision(),
    'suspended', public.insurance_recon_production_automation_suspended(),
    'suspended_at', (SELECT value FROM public.insurance_recon_settings WHERE key = 'production_automation_suspended_at'),
    'reason', (SELECT value FROM public.insurance_recon_settings WHERE key = 'production_automation_suspension_reason'),
    'deferred_queue_pending', (SELECT count(*) FROM public.insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL),
    'payment_inbox_recon_queue', (SELECT count(*) FROM public.payment_inbox_recon_queue),
    'cron', coalesce((
      SELECT jsonb_agg(jsonb_build_object('jobname', j.jobname, 'active', j.active, 'schedule', j.schedule) ORDER BY j.jobname)
      FROM cron.job j
      WHERE j.jobname IN ('insurance-recon-deferred-card-sync-ist', 'insurance-recon-auto-apply-maintenance-ist')
    ), '[]'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION public.insurance_recon_automation_suspend_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_automation_suspend_status() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.insurance_recon_reactivate_production_automation(p_authorization text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_expected text;
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'reactivation requires service_role or postgres' USING ERRCODE = '42501';
  END IF;

  SELECT btrim(value) INTO v_expected
  FROM public.insurance_recon_settings
  WHERE key = 'production_automation_reactivation_token';

  IF coalesce(v_expected, '') = '' THEN
    RAISE EXCEPTION 'reactivation token not configured — set insurance_recon_settings.production_automation_reactivation_token before authorizing'
      USING ERRCODE = '55000';
  END IF;

  IF btrim(coalesce(p_authorization, '')) <> v_expected THEN
    RAISE EXCEPTION 'reactivation denied' USING ERRCODE = '42501';
  END IF;

  UPDATE public.insurance_recon_settings
  SET value = 'false', updated_at = now()
  WHERE key = 'production_automation_suspended';

  UPDATE public.insurance_recon_settings
  SET value = now()::text, updated_at = now()
  WHERE key = 'production_automation_reactivated_at';

  DELETE FROM public.insurance_recon_settings WHERE key = 'production_automation_reactivation_token';

  PERFORM public.insurance_recon_reschedule_insurance_cron_dbl_0273();

  RETURN public.insurance_recon_automation_suspend_status();
END;
$$;
REVOKE ALL ON FUNCTION public.insurance_recon_reactivate_production_automation(text) FROM PUBLIC, anon, authenticated;

INSERT INTO public.insurance_recon_settings (key, value, updated_at)
VALUES
  ('production_automation_suspended', 'true', now()),
  ('production_automation_suspended_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), now()),
  ('production_automation_suspension_reason', 'Owner directive: suspend all insurance recon automation until explicit reauthorization (DBL-0277)', now()),
  ('production_automation_reactivation_token', '', now())
ON CONFLICT (key) DO UPDATE
SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;

-- ── Gates on matcher / sync entry points ────────────────────────────────────

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF public.insurance_recon_automation_blocked() THEN
    RETURN;
  END IF;
  IF nullif(btrim(p_match_key), '') IS NOT NULL THEN
    PERFORM public.insurance_recon_apply_graph_supersession(btrim(p_match_key));
  END IF;
  PERFORM public.refresh_insurance_recon_match_core(p_match_key);
END;
$$;

-- Patch production function bodies in-place (preserve financial logic; add early suspend exits).
DO $mig$
DECLARE
  d text;
  o text;
  v_anchor text;
BEGIN
  -- apply_graph_supersession
  d := pg_get_functiondef('public.insurance_recon_apply_graph_supersession(text)'::regprocedure);
  o := d;
  v_anchor := $a$  IF nullif(btrim(p_match_key), '') IS NULL THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'empty_key');
  END IF;$a$;
  IF position('automation_suspended' in d) = 0 THEN
    d := replace(d, v_anchor, v_anchor || $b$
  IF public.insurance_recon_automation_blocked() THEN
    RETURN jsonb_build_object('outcome', 'automation_suspended', 'match_key', p_match_key);
  END IF;$b$);
    IF d = o THEN RAISE EXCEPTION 'DBL-0277: anchor missing on insurance_recon_apply_graph_supersession'; END IF;
    EXECUTE d;
  END IF;

  -- bodyshop_insurance_recon_schedule_card_recon
  d := pg_get_functiondef('public.bodyshop_insurance_recon_schedule_card_recon(integer,text,boolean)'::regprocedure);
  o := d;
  v_anchor := $a$  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN$a$;
  IF position('automation_suspended' in d) = 0 THEN
    d := replace(d, v_anchor, $b$  IF public.insurance_recon_automation_blocked() THEN
    RETURN jsonb_build_object(
      'outcome', 'automation_suspended',
      'repair_card_id', p_repair_card_id,
      'revision', public.insurance_recon_automation_suspension_revision()
    );
  END IF;
$b$ || v_anchor);
    IF d = o THEN RAISE EXCEPTION 'DBL-0277: anchor missing on bodyshop_insurance_recon_schedule_card_recon'; END IF;
    EXECUTE d;
  END IF;

  -- sync_bodyshop_insurance_recon_for_card
  d := pg_get_functiondef('public.sync_bodyshop_insurance_recon_for_card(integer,boolean,boolean)'::regprocedure);
  o := d;
  v_anchor := $a$  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN$a$;
  IF position('automation_suspended' in d) = 0 THEN
    d := replace(d, v_anchor, $b$  IF public.insurance_recon_automation_blocked() AND NOT coalesce(p_dry_run, false) THEN
    RETURN jsonb_build_object(
      'outcome', 'automation_suspended',
      'repair_card_id', p_repair_card_id,
      'revision', public.insurance_recon_automation_suspension_revision()
    );
  END IF;
$b$ || v_anchor);
    IF d = o THEN RAISE EXCEPTION 'DBL-0277: anchor missing on sync_bodyshop_insurance_recon_for_card'; END IF;
    EXECUTE d;
  END IF;

  -- insurance_recon_drain_deferred_card_sync
  d := pg_get_functiondef('public.insurance_recon_drain_deferred_card_sync(integer,integer)'::regprocedure);
  o := d;
  v_anchor := $a$BEGIN
  SELECT count(*) INTO v_pending
  FROM public.insurance_recon_deferred_card_sync_queue q
  WHERE q.completed_at IS NULL;$a$;
  IF position('automation_suspended' in d) = 0 THEN
    d := replace(d, v_anchor, $b$BEGIN
  IF public.insurance_recon_automation_blocked() THEN
    RETURN jsonb_build_object(
      'revision', public.insurance_recon_automation_suspension_revision(),
      'outcome', 'automation_suspended',
      'pending', (SELECT count(*) FROM public.insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL),
      'processed', 0
    );
  END IF;
  SELECT count(*) INTO v_pending
  FROM public.insurance_recon_deferred_card_sync_queue q
  WHERE q.completed_at IS NULL;$b$);
    IF d = o THEN RAISE EXCEPTION 'DBL-0277: anchor missing on insurance_recon_drain_deferred_card_sync'; END IF;
    EXECUTE d;
  END IF;

  -- insurance_recon_auto_apply_maintenance_sweep
  d := pg_get_functiondef('public.insurance_recon_auto_apply_maintenance_sweep(integer,integer)'::regprocedure);
  o := d;
  v_anchor := $a$BEGIN
  v_deadline := v_started + make_interval(secs => greatest(v_budget_ms::numeric / 1000.0 - 12.0, 10.0));$a$;
  IF position('automation_suspended' in d) = 0 THEN
    d := replace(d, v_anchor, $b$BEGIN
  IF public.insurance_recon_automation_blocked() THEN
    RETURN jsonb_build_object(
      'revision', public.insurance_recon_automation_suspension_revision(),
      'outcome', 'automation_suspended'
    );
  END IF;
  v_deadline := v_started + make_interval(secs => greatest(v_budget_ms::numeric / 1000.0 - 12.0, 10.0));$b$);
    IF d = o THEN RAISE EXCEPTION 'DBL-0277: anchor missing on insurance_recon_auto_apply_maintenance_sweep'; END IF;
    EXECUTE d;
  END IF;

  -- insurance_recon_drain_recalc_queue
  d := pg_get_functiondef('public.insurance_recon_drain_recalc_queue(integer)'::regprocedure);
  o := d;
  IF position('automation_suspended' in d) = 0 AND d IS NOT NULL THEN
    d := replace(d, 'BEGIN', $b$BEGIN
  IF public.insurance_recon_automation_blocked() THEN
    RETURN jsonb_build_object('outcome', 'automation_suspended');
  END IF;$b$);
    IF d = o THEN RAISE EXCEPTION 'DBL-0277: anchor missing on insurance_recon_drain_recalc_queue'; END IF;
    EXECUTE d;
  END IF;
END $mig$;

-- Background payment-inbox recon must not enqueue/sync while suspended.
CREATE OR REPLACE PROCEDURE public.payment_inbox_recon_tick()
LANGUAGE plpgsql
AS $$
DECLARE
  v_card integer;
  v_at timestamptz;
  v_err text;
  n integer := 0;
BEGIN
  IF public.insurance_recon_production_automation_suspended() THEN
    RETURN;
  END IF;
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
      DELETE FROM public.payment_inbox_recon_queue WHERE repair_card_id = v_card AND requested_at = v_at;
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

-- Unschedule insurance automation crons (no cron.job UPDATE — management API lacks privilege).
CREATE OR REPLACE FUNCTION public.insurance_recon_unschedule_insurance_automation_cron_dbl_0277()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_jobid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RETURN;
  END IF;
  FOR v_jobid IN
    SELECT jobid FROM cron.job
    WHERE jobname IN (
      'insurance-recon-deferred-card-sync-ist',
      'insurance-recon-auto-apply-maintenance-ist'
    )
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;
END;
$$;

SELECT public.insurance_recon_unschedule_insurance_automation_cron_dbl_0277();

CREATE OR REPLACE FUNCTION public.insurance_recon_reschedule_insurance_cron_dbl_0273()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_jobid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RETURN;
  END IF;

  IF public.insurance_recon_production_automation_suspended() THEN
    PERFORM public.insurance_recon_unschedule_insurance_automation_cron_dbl_0277();
    RETURN;
  END IF;

  FOR v_jobid IN
    SELECT jobid FROM cron.job WHERE jobname = 'insurance-recon-deferred-card-sync-ist'
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  PERFORM cron.schedule(
    'insurance-recon-deferred-card-sync-ist',
    '1-58/3 * * * *',
    $cron$SELECT public.insurance_recon_drain_deferred_card_sync(10, 150000);$cron$
  );

  FOR v_jobid IN
    SELECT jobid FROM cron.job WHERE jobname = 'insurance-recon-auto-apply-maintenance-ist'
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  PERFORM cron.schedule(
    'insurance-recon-auto-apply-maintenance-ist',
    '2,17,32,47 * * * *',
    $cron$SELECT public.insurance_recon_auto_apply_maintenance_sweep(4, 90000);$cron$
  );
END;
$$;

COMMIT;