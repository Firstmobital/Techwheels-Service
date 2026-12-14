-- DBL-0204a: Deferred card-sync drain — 3-minute cron, overlap guard, empty fast-exit,
-- live-mailbox queue priority, automatic retry on transient DB/API failures.

CREATE OR REPLACE FUNCTION public.insurance_recon_ingest_timeout_guard_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261214-dbl-0204a';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_enqueue_deferred_card_sync(
  p_repair_card_id integer,
  p_match_key text DEFAULT NULL,
  p_reason text DEFAULT 'mailbox_ingest'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN;
  END IF;
  INSERT INTO public.insurance_recon_deferred_card_sync_queue (
    repair_card_id, match_key, reason, requested_at, attempt_count, last_error, completed_at
  ) VALUES (
    p_repair_card_id,
    nullif(btrim(p_match_key), ''),
    coalesce(nullif(btrim(p_reason), ''), 'mailbox_ingest'),
    now(),
    0,
    NULL,
    NULL
  )
  ON CONFLICT (repair_card_id) DO UPDATE SET
    match_key = COALESCE(EXCLUDED.match_key, insurance_recon_deferred_card_sync_queue.match_key),
    reason = EXCLUDED.reason,
    requested_at = now(),
    completed_at = NULL,
    last_error = NULL,
    attempt_count = 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_drain_deferred_card_sync(
  p_limit integer DEFAULT 10,
  p_max_ms integer DEFAULT 150000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_card integer;
  v_sync jsonb;
  v_processed integer := 0;
  v_ok integer := 0;
  v_err integer := 0;
  v_pending bigint;
  v_got_lock boolean := false;
  v_samples jsonb := '[]'::jsonb;
  v_lock_key constant integer := 883422;
  v_lock_id constant integer := 7;
BEGIN
  SELECT count(*) INTO v_pending
  FROM public.insurance_recon_deferred_card_sync_queue q
  WHERE q.completed_at IS NULL;

  IF coalesce(v_pending, 0) = 0 THEN
    RETURN jsonb_build_object(
      'revision', public.insurance_recon_ingest_timeout_guard_revision(),
      'outcome', 'empty',
      'pending', 0,
      'processed', 0,
      'synced_ok', 0,
      'errors', 0,
      'remaining', 0
    );
  END IF;

  v_got_lock := pg_try_advisory_lock(v_lock_key, v_lock_id);
  IF NOT coalesce(v_got_lock, false) THEN
    RETURN jsonb_build_object(
      'revision', public.insurance_recon_ingest_timeout_guard_revision(),
      'outcome', 'overlap_skip',
      'pending', v_pending,
      'processed', 0,
      'synced_ok', 0,
      'errors', 0,
      'remaining', v_pending,
      'note', 'another drain invocation is running'
    );
  END IF;

  BEGIN
    PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);
    PERFORM set_config('statement_timeout', '110s', true);

    FOR v_card IN
      SELECT q.repair_card_id
      FROM public.insurance_recon_deferred_card_sync_queue q
      WHERE q.completed_at IS NULL
      ORDER BY
        CASE WHEN q.reason = 'mailbox_ingest_live' THEN 0 ELSE 1 END,
        q.requested_at DESC
      LIMIT greatest(p_limit, 1)
    LOOP
      EXIT WHEN p_max_ms IS NOT NULL
        AND extract(epoch FROM (clock_timestamp() - v_started)) * 1000 >= p_max_ms;

      v_processed := v_processed + 1;
      BEGIN
        v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, false, false);
        PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(v_card);
        DELETE FROM public.insurance_recon_deferred_card_sync_queue
        WHERE repair_card_id = v_card;

        v_ok := v_ok + 1;
        IF jsonb_array_length(v_samples) < 8 THEN
          v_samples := v_samples || jsonb_build_array(jsonb_build_object(
            'repair_card_id', v_card,
            'outcome', coalesce(v_sync->>'outcome', 'unknown')
          ));
        END IF;
      EXCEPTION
        WHEN OTHERS THEN
          v_err := v_err + 1;
          UPDATE public.insurance_recon_deferred_card_sync_queue
          SET attempt_count = attempt_count + 1,
              last_error = left(
                coalesce(SQLSTATE, '') || ' ' || coalesce(SQLERRM, 'unknown'),
                500
              ),
              requested_at = now()
          WHERE repair_card_id = v_card;
      END;
    END LOOP;
  EXCEPTION
    WHEN OTHERS THEN
      IF v_got_lock THEN
        PERFORM pg_advisory_unlock(v_lock_key, v_lock_id);
        v_got_lock := false;
      END IF;
      RAISE;
  END;

  IF v_got_lock THEN
    PERFORM pg_advisory_unlock(v_lock_key, v_lock_id);
  END IF;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_ingest_timeout_guard_revision(),
    'outcome', 'drained',
    'pending_at_start', v_pending,
    'processed', v_processed,
    'synced_ok', v_ok,
    'errors', v_err,
    'remaining', (
      SELECT count(*) FROM public.insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL
    ),
    'samples', v_samples
  );
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_drain_deferred_card_sync(integer, integer) IS
  'Drain deferred card sync: empty fast-exit, advisory overlap lock, live-first priority, retry retained rows (DBL-0204a).';

CREATE OR REPLACE FUNCTION public.insurance_recon_reschedule_deferred_card_sync_cron()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_jobid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed — skipping insurance-recon-deferred-card-sync';
    RETURN;
  END IF;

  FOR v_jobid IN
    SELECT jobid FROM cron.job WHERE jobname = 'insurance-recon-deferred-card-sync-ist'
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  PERFORM cron.schedule(
    'insurance-recon-deferred-card-sync-ist',
    '*/3 * * * *',
    $cron$SELECT public.insurance_recon_drain_deferred_card_sync(10, 150000);$cron$
  );
END;
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_post_ingest_card_sync(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
  v_reason text := 'mailbox_ingest_backfill';
  v_latest_mail date;
BEGIN
  IF coalesce(current_setting('bodyshop.insurance_recon_sync_depth', true), '') = '1' THEN
    RETURN;
  END IF;
  IF nullif(btrim(p_match_key), '') IS NULL THEN
    RETURN;
  END IF;

  SELECT cs.repair_card_id INTO v_card
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = btrim(p_match_key)
   ORDER BY cs.updated_at DESC
   LIMIT 1;

  IF coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '') = '1' THEN
    IF v_card IS NOT NULL THEN
      SELECT max(e.email_date_ist) INTO v_latest_mail
        FROM public.insurance_recon_events e
       WHERE e.match_key = btrim(p_match_key)
         AND e.effective_status = 'active'
         AND e.event_type = 'mailbox_evidence';

      IF v_latest_mail IS NOT NULL AND v_latest_mail >= (current_date - 3) THEN
        v_reason := 'mailbox_ingest_live';
      END IF;

      PERFORM public.insurance_recon_enqueue_deferred_card_sync(
        v_card, btrim(p_match_key), v_reason
      );
    END IF;
    RETURN;
  END IF;

  IF v_card IS NOT NULL THEN
    PERFORM public.sync_bodyshop_insurance_recon_for_card(v_card, false, false);
    PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(v_card);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_insurance_recon_event_schedule_card_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
  v_key text;
  v_reason text := 'mailbox_ingest_backfill';
  v_latest_mail date;
BEGIN
  IF coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '') = '1' THEN
    v_key := nullif(btrim(NEW.match_key), '');
    IF v_key IS NOT NULL AND NEW.effective_status = 'active' THEN
      SELECT cs.repair_card_id INTO v_card
        FROM public.insurance_recon_claim_status cs
       WHERE cs.match_key = v_key AND cs.repair_card_id IS NOT NULL
       ORDER BY cs.updated_at DESC
       LIMIT 1;
      IF v_card IS NULL AND NEW.match_key IS NOT NULL THEN
        SELECT cs.repair_card_id INTO v_card
          FROM public.insurance_recon_claim_status cs
         WHERE cs.match_key = v_key
         LIMIT 1;
      END IF;
      IF v_card IS NOT NULL THEN
        IF NEW.event_type = 'mailbox_evidence'
          AND NEW.email_date_ist IS NOT NULL
          AND NEW.email_date_ist >= (current_date - 3) THEN
          v_reason := 'mailbox_ingest_live';
        END IF;
        PERFORM public.insurance_recon_enqueue_deferred_card_sync(v_card, v_key, v_reason);
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.match_key IS NOT DISTINCT FROM OLD.match_key
     AND NEW.effective_status IS NOT DISTINCT FROM OLD.effective_status
     AND coalesce(NEW.excluded_from_post, false) IS NOT DISTINCT FROM coalesce(OLD.excluded_from_post, false)
     AND NEW.event_type IS NOT DISTINCT FROM OLD.event_type
     AND coalesce(NEW.net_inr, 0) IS NOT DISTINCT FROM coalesce(OLD.net_inr, 0)
     AND coalesce(NEW.do_amount_inr, 0) IS NOT DISTINCT FROM coalesce(OLD.do_amount_inr, 0) THEN
    RETURN NEW;
  END IF;

  v_key := nullif(btrim(NEW.match_key), '');
  IF v_key IS NULL OR NEW.effective_status IS DISTINCT FROM 'active' THEN
    RETURN NEW;
  END IF;

  SELECT cs.repair_card_id INTO v_card
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = v_key
     AND cs.repair_card_id IS NOT NULL
   ORDER BY cs.updated_at DESC
   LIMIT 1;

  IF v_card IS NOT NULL THEN
    PERFORM public.bodyshop_insurance_recon_schedule_card_recon(v_card, NULL, true);
  END IF;
  RETURN NEW;
END;
$$;

SELECT public.insurance_recon_reschedule_deferred_card_sync_cron();