-- DBL-0273 — Insurance maintenance sweep: finish within pg_cron budget; reduce connection startup pile-ups.
-- Preserves eligibility (DBL-0192), financial rules, and cursor-based backlog recovery (DBL-0270).

BEGIN;

CREATE OR REPLACE FUNCTION public.insurance_recon_ingest_timeout_guard_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261223-dbl-0273';
$$;

DROP FUNCTION IF EXISTS public.insurance_recon_auto_apply_post_missing_batch(integer, integer);
DROP FUNCTION IF EXISTS public.insurance_recon_auto_apply_do_capture_missing_batch(integer, integer);
DROP FUNCTION IF EXISTS public.insurance_recon_auto_apply_do_reconcile_batch(integer, integer);

-- Same boolean result as before; one repair_cards lookup instead of nested cash/foc call per evaluation.
CREATE OR REPLACE FUNCTION public.insurance_recon_repair_card_identity_eligible(p_card_id integer)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT
    p_card_id IS NOT NULL
    AND p_card_id > 0
    AND EXISTS (
      SELECT 1
      FROM public.bodyshop_repair_cards c
      WHERE c.id = p_card_id
        AND coalesce(c.overall_status, 'active') <> 'cancelled'
        AND lower(btrim(coalesce(c.customer_type, ''))) NOT IN ('cash', 'foc')
    );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_post_missing_batch(
  p_limit integer DEFAULT 12,
  p_after_repair_card_id integer DEFAULT NULL,
  p_deadline timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
  v_key text;
  v_n integer := 0;
  v_ok integer := 0;
  v_samples jsonb := '[]'::jsonb;
  v_sync jsonb;
  v_lim integer := greatest(coalesce(p_limit, 12), 1);
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  FOR v_card, v_key IN
    SELECT cs.repair_card_id, cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE cs.repair_card_id IS NOT NULL
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND (p_after_repair_card_id IS NULL OR cs.repair_card_id > p_after_repair_card_id)
      AND (
        cs.action_code IN ('POST_MISSING', 'AMOUNT_MISMATCH')
        OR public._bodyshop_insurance_recon_has_scoped_component_underpost(cs.repair_card_id, cs.match_key)
      )
    ORDER BY
      CASE
        WHEN cs.action_code = 'POST_MISSING' THEN 0
        WHEN cs.action_code = 'AMOUNT_MISMATCH' THEN 1
        ELSE 2
      END,
      cs.repair_card_id
    LIMIT v_lim
  LOOP
    EXIT WHEN p_deadline IS NOT NULL AND clock_timestamp() >= p_deadline;

    v_n := v_n + 1;
    BEGIN
      v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, false, true);
      IF coalesce(v_sync->>'outcome', '') IN ('processed', 'eligible') THEN
        v_ok := v_ok + 1;
      END IF;
      IF jsonb_array_length(v_samples) < 12 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'repair_card_id', v_card,
          'match_key', v_key,
          'outcome', v_sync->>'outcome',
          'reason', v_sync->>'reason'
        ));
      END IF;
    EXCEPTION
      WHEN OTHERS THEN
        IF jsonb_array_length(v_samples) < 12 THEN
          v_samples := v_samples || jsonb_build_array(jsonb_build_object(
            'repair_card_id', v_card,
            'match_key', v_key,
            'outcome', 'error',
            'reason', left(SQLERRM, 200)
          ));
        END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_auto_apply_revision(),
    'attempted', v_n,
    'processed_ok', v_ok,
    'samples', v_samples,
    'stopped_early', (p_deadline IS NOT NULL AND clock_timestamp() >= p_deadline)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_do_capture_missing_batch(
  p_limit integer DEFAULT 12,
  p_after_repair_card_id integer DEFAULT NULL,
  p_deadline timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $function$
DECLARE
  v_card integer;
  v_key text;
  v_n integer := 0;
  v_ok integer := 0;
  v_samples jsonb := '[]'::jsonb;
  v_sync jsonb;
  v_lim integer := greatest(coalesce(p_limit, 12), 1);
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  FOR v_card, v_key IN
    SELECT cs.repair_card_id, cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE cs.action_code = 'DO_CAPTURE_MISSING'
      AND cs.repair_card_id IS NOT NULL
      AND coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01
      AND NOT ('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}')))
      AND (p_after_repair_card_id IS NULL OR cs.repair_card_id > p_after_repair_card_id)
    ORDER BY cs.repair_card_id
    LIMIT v_lim
  LOOP
    EXIT WHEN p_deadline IS NOT NULL AND clock_timestamp() >= p_deadline;

    v_n := v_n + 1;
    BEGIN
      v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, false, true);
      IF coalesce(v_sync->>'outcome', '') IN ('processed', 'eligible') THEN
        v_ok := v_ok + 1;
      END IF;
      IF jsonb_array_length(v_samples) < 12 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'repair_card_id', v_card, 'match_key', v_key,
          'outcome', v_sync->>'outcome', 'reason', v_sync->>'reason'
        ));
      END IF;
    EXCEPTION
      WHEN OTHERS THEN
        IF jsonb_array_length(v_samples) < 12 THEN
          v_samples := v_samples || jsonb_build_array(jsonb_build_object(
            'repair_card_id', v_card, 'match_key', v_key,
            'outcome', 'error', 'reason', left(SQLERRM, 200)
          ));
        END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_auto_apply_revision(),
    'attempted', v_n, 'processed_ok', v_ok, 'samples', v_samples,
    'stopped_early', (p_deadline IS NOT NULL AND clock_timestamp() >= p_deadline)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_do_reconcile_batch(
  p_limit integer DEFAULT 12,
  p_after_repair_card_id integer DEFAULT NULL,
  p_deadline timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
  v_key text;
  v_n integer := 0;
  v_ok integer := 0;
  v_samples jsonb := '[]'::jsonb;
  v_sync jsonb;
  v_lim integer := greatest(coalesce(p_limit, 12), 1);
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  FOR v_card, v_key IN
    SELECT cs.repair_card_id, cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE cs.repair_card_id IS NOT NULL
      AND 'DO_AMOUNT_MISMATCH' = ANY (coalesce(cs.exception_codes, '{}'::text[]))
      AND public.bodyshop_recon_ops_do_awaiting_reconcile(
        cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
      )
      AND NOT ('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'::text[])))
      AND (p_after_repair_card_id IS NULL OR cs.repair_card_id > p_after_repair_card_id)
    ORDER BY cs.repair_card_id
    LIMIT v_lim
  LOOP
    EXIT WHEN p_deadline IS NOT NULL AND clock_timestamp() >= p_deadline;

    v_n := v_n + 1;
    BEGIN
      v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, false, true);
      IF coalesce(v_sync->>'outcome', '') IN ('processed', 'eligible') THEN
        v_ok := v_ok + 1;
      END IF;
      IF jsonb_array_length(v_samples) < 12 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'repair_card_id', v_card,
          'match_key', v_key,
          'outcome', v_sync->>'outcome',
          'reason', v_sync->>'reason'
        ));
      END IF;
    EXCEPTION
      WHEN OTHERS THEN
        IF jsonb_array_length(v_samples) < 12 THEN
          v_samples := v_samples || jsonb_build_array(jsonb_build_object(
            'repair_card_id', v_card,
            'match_key', v_key,
            'outcome', 'error',
            'reason', left(SQLERRM, 200)
          ));
        END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_auto_apply_revision(),
    'attempted', v_n,
    'processed_ok', v_ok,
    'samples', v_samples,
    'stopped_early', (p_deadline IS NOT NULL AND clock_timestamp() >= p_deadline)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_maintenance_sweep(
  p_limit_per_pass integer DEFAULT 4,
  p_max_ms integer DEFAULT 90000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_deadline timestamptz;
  v_got_lock boolean := false;
  v_lock_key constant integer := 883422;
  v_lock_id constant integer := 8;
  v_lim integer := greatest(least(coalesce(p_limit_per_pass, 4), 6), 1);
  v_budget_ms integer := greatest(coalesce(p_max_ms, 90000), 15000);
  v_after integer;
  v_post_missing jsonb;
  v_do_capture jsonb;
  v_do_reconcile jsonb;
  v_has_work boolean;
BEGIN
  v_deadline := v_started + make_interval(secs => greatest(v_budget_ms::numeric / 1000.0 - 12.0, 10.0));

  SELECT EXISTS (
    SELECT 1
    FROM public.insurance_recon_claim_status cs
    WHERE cs.repair_card_id IS NOT NULL
      AND (
        cs.action_code IN ('POST_MISSING', 'AMOUNT_MISMATCH', 'DO_CAPTURE_MISSING')
        OR 'DO_AMOUNT_MISMATCH' = ANY (coalesce(cs.exception_codes, '{}'::text[]))
      )
    LIMIT 1
  ) INTO v_has_work;

  IF NOT coalesce(v_has_work, false) THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.insurance_recon_claim_status cs
      WHERE cs.repair_card_id IS NOT NULL
        AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
        AND public._bodyshop_insurance_recon_has_scoped_component_underpost(cs.repair_card_id, cs.match_key)
      LIMIT 1
    ) INTO v_has_work;
  END IF;

  IF NOT coalesce(v_has_work, false) THEN
    RETURN jsonb_build_object(
      'revision', public.insurance_recon_ingest_timeout_guard_revision(),
      'outcome', 'idle',
      'attempted_post_missing', 0,
      'attempted_do_capture', 0,
      'attempted_do_reconcile', 0
    );
  END IF;

  v_got_lock := pg_try_advisory_lock(v_lock_key, v_lock_id);
  IF NOT coalesce(v_got_lock, false) THEN
    RETURN jsonb_build_object(
      'revision', public.insurance_recon_ingest_timeout_guard_revision(),
      'outcome', 'overlap_skip',
      'note', 'another maintenance sweep is running'
    );
  END IF;

  BEGIN
    PERFORM set_config('statement_timeout', '75s', true);

  IF clock_timestamp() < v_deadline THEN
    v_after := public._insurance_recon_sweep_cursor_get('post_missing');
    v_post_missing := public.insurance_recon_auto_apply_post_missing_batch(
      v_lim, NULLIF(v_after, 0), v_deadline
    );
    PERFORM public._insurance_recon_sweep_advance_cursor('post_missing', v_post_missing, v_after);
  END IF;

  IF clock_timestamp() < v_deadline THEN
    v_after := public._insurance_recon_sweep_cursor_get('do_capture');
    v_do_capture := public.insurance_recon_auto_apply_do_capture_missing_batch(
      v_lim, NULLIF(v_after, 0), v_deadline
    );
    PERFORM public._insurance_recon_sweep_advance_cursor('do_capture', v_do_capture, v_after);
  END IF;

  IF clock_timestamp() < v_deadline THEN
    v_after := public._insurance_recon_sweep_cursor_get('do_reconcile');
    v_do_reconcile := public.insurance_recon_auto_apply_do_reconcile_batch(
      v_lim, NULLIF(v_after, 0), v_deadline
    );
    PERFORM public._insurance_recon_sweep_advance_cursor('do_reconcile', v_do_reconcile, v_after);
  END IF;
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
    'outcome', 'swept',
    'limit_per_pass', v_lim,
    'deadline_utc', v_deadline,
    'post_missing_pass', coalesce(v_post_missing, '{}'::jsonb),
    'do_capture_pass', coalesce(v_do_capture, '{}'::jsonb),
    'do_reconcile_pass', coalesce(v_do_reconcile, '{}'::jsonb),
    'elapsed_ms', round(extract(epoch FROM (clock_timestamp() - v_started)) * 1000)::integer
  );
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_auto_apply_maintenance_sweep(integer, integer) IS
  'DBL-0273: Time-budgeted maintenance sweep (default 4 cards / 90s wall) with cursor recovery; staggered cron.';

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
    RAISE NOTICE 'pg_cron not installed — skip insurance cron reschedule';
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

SELECT public.insurance_recon_reschedule_insurance_cron_dbl_0273();

REVOKE ALL ON FUNCTION public.insurance_recon_auto_apply_post_missing_batch(integer, integer, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_auto_apply_post_missing_batch(integer, integer, timestamptz) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_auto_apply_do_capture_missing_batch(integer, integer, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_auto_apply_do_capture_missing_batch(integer, integer, timestamptz) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_auto_apply_do_reconcile_batch(integer, integer, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_auto_apply_do_reconcile_batch(integer, integer, timestamptz) TO authenticated, service_role;

COMMIT;