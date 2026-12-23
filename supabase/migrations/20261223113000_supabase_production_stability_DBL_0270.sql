-- DBL-0270 — SUPABASE-001 production stability (Dec 2026 audit)
-- 1) Insurance recon: fast-exit deferred drain; auto-apply on dedicated maintenance sweep + cursors.
-- 2) Payment inbox sync cadence 30s → 60s (pg_cron minute tick).
-- 3) BUSY reconciliation_list: optional skip full count (pagination).
-- Rollback: supabase/sql_checks/rollback/20261223113000_supabase_production_stability_rollback_DBL_0270.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.insurance_recon_ingest_timeout_guard_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261223-dbl-0270';
$$;

CREATE TABLE IF NOT EXISTS public.insurance_recon_auto_apply_sweep_cursors (
  sweep_kind text PRIMARY KEY,
  last_repair_card_id integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.insurance_recon_auto_apply_sweep_cursors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.insurance_recon_auto_apply_sweep_cursors FROM PUBLIC, anon, authenticated;

INSERT INTO public.insurance_recon_auto_apply_sweep_cursors (sweep_kind)
VALUES ('post_missing'), ('do_capture'), ('do_reconcile')
ON CONFLICT (sweep_kind) DO NOTHING;

CREATE OR REPLACE FUNCTION public._insurance_recon_sweep_cursor_get(p_kind text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT coalesce(
    (SELECT c.last_repair_card_id FROM public.insurance_recon_auto_apply_sweep_cursors c WHERE c.sweep_kind = p_kind),
    0
  );
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_sweep_advance_cursor(p_kind text, p_batch jsonb, p_started_after integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_attempted integer := coalesce((p_batch ->> 'attempted')::integer, 0);
  v_max integer := greatest(coalesce(p_started_after, 0), 0);
  v_sample jsonb;
BEGIN
  IF v_attempted <= 0 THEN
    UPDATE public.insurance_recon_auto_apply_sweep_cursors
    SET last_repair_card_id = 0, updated_at = now()
    WHERE sweep_kind = p_kind;
    RETURN 0;
  END IF;

  FOR v_sample IN
    SELECT value FROM jsonb_array_elements(coalesce(p_batch -> 'samples', '[]'::jsonb))
  LOOP
    v_max := greatest(v_max, coalesce((v_sample ->> 'repair_card_id')::integer, 0));
  END LOOP;

  INSERT INTO public.insurance_recon_auto_apply_sweep_cursors (sweep_kind, last_repair_card_id, updated_at)
  VALUES (p_kind, v_max, now())
  ON CONFLICT (sweep_kind) DO UPDATE
  SET last_repair_card_id = EXCLUDED.last_repair_card_id, updated_at = now();

  RETURN v_max;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_maintenance_sweep(
  p_limit_per_pass integer DEFAULT 8,
  p_max_ms integer DEFAULT 120000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_got_lock boolean := false;
  v_lock_key constant integer := 883422;
  v_lock_id constant integer := 8;
  v_lim integer := greatest(coalesce(p_limit_per_pass, 8), 1);
  v_after integer;
  v_post_missing jsonb;
  v_do_capture jsonb;
  v_do_reconcile jsonb;
  v_has_work boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.insurance_recon_claim_status cs
    WHERE cs.repair_card_id IS NOT NULL
      AND (
        cs.action_code IN ('POST_MISSING', 'AMOUNT_MISMATCH')
        OR cs.action_code = 'DO_CAPTURE_MISSING'
        OR (
          'DO_AMOUNT_MISMATCH' = ANY (coalesce(cs.exception_codes, '{}'::text[]))
          AND public.bodyshop_recon_ops_do_awaiting_reconcile(
            cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
          )
        )
        OR public._bodyshop_insurance_recon_has_scoped_component_underpost(cs.repair_card_id, cs.match_key)
      )
    LIMIT 1
  ) INTO v_has_work;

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
    PERFORM set_config('statement_timeout', '110s', true);

    IF p_max_ms IS NULL OR extract(epoch FROM (clock_timestamp() - v_started)) * 1000 < p_max_ms THEN
      v_after := public._insurance_recon_sweep_cursor_get('post_missing');
      v_post_missing := public.insurance_recon_auto_apply_post_missing_batch(v_lim, NULLIF(v_after, 0));
      PERFORM public._insurance_recon_sweep_advance_cursor('post_missing', v_post_missing, v_after);
    END IF;

    IF p_max_ms IS NULL OR extract(epoch FROM (clock_timestamp() - v_started)) * 1000 < p_max_ms THEN
      v_after := public._insurance_recon_sweep_cursor_get('do_capture');
      v_do_capture := public.insurance_recon_auto_apply_do_capture_missing_batch(v_lim, NULLIF(v_after, 0));
      PERFORM public._insurance_recon_sweep_advance_cursor('do_capture', v_do_capture, v_after);
    END IF;

    IF p_max_ms IS NULL OR extract(epoch FROM (clock_timestamp() - v_started)) * 1000 < p_max_ms THEN
      v_after := public._insurance_recon_sweep_cursor_get('do_reconcile');
      v_do_reconcile := public.insurance_recon_auto_apply_do_reconcile_batch(v_lim, NULLIF(v_after, 0));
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
    'post_missing_pass', coalesce(v_post_missing, '{}'::jsonb),
    'do_capture_pass', coalesce(v_do_capture, '{}'::jsonb),
    'do_reconcile_pass', coalesce(v_do_reconcile, '{}'::jsonb),
    'elapsed_ms', round(extract(epoch FROM (clock_timestamp() - v_started)) * 1000)::integer
  );
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_auto_apply_maintenance_sweep(integer, integer) IS
  'DBL-0270: Capped insurance-recon auto-apply (POST_MISSING, DO capture/reconcile) with cursors; separate from deferred drain.';

CREATE OR REPLACE FUNCTION public.insurance_recon_drain_deferred_card_sync(
  p_limit integer DEFAULT 10,
  p_max_ms integer DEFAULT 150000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $function$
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
  v_post_missing jsonb;
  v_do_capture jsonb;
  v_do_reconcile jsonb;
  v_spare integer;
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
      'remaining', 0,
      'note', 'fast_exit; auto-apply runs on insurance-recon-auto-apply-maintenance-ist'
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

    v_spare := greatest(greatest(p_limit, 1) - v_processed, 0);
    IF v_spare > 0
      AND p_max_ms IS NOT NULL
      AND extract(epoch FROM (clock_timestamp() - v_started)) * 1000 < p_max_ms * 0.85 THEN
      v_post_missing := public.insurance_recon_auto_apply_post_missing_batch(
        greatest(v_spare / 2, 1), NULL
      );
      v_do_capture := public.insurance_recon_auto_apply_do_capture_missing_batch(
        greatest(v_spare / 2, 1), NULL
      );
      v_do_reconcile := public.insurance_recon_auto_apply_do_reconcile_batch(
        greatest(v_spare / 2, 1), NULL
      );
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
    'outcome', 'drained',
    'pending_at_start', v_pending,
    'processed', v_processed,
    'synced_ok', v_ok,
    'errors', v_err,
    'remaining', (
      SELECT count(*) FROM public.insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL
    ),
    'samples', v_samples,
    'post_missing_pass', coalesce(v_post_missing, '{}'::jsonb),
    'do_capture_pass', coalesce(v_do_capture, '{}'::jsonb),
    'do_reconcile_pass', coalesce(v_do_reconcile, '{}'::jsonb)
  );
END;
$function$;

COMMENT ON FUNCTION public.insurance_recon_drain_deferred_card_sync(integer, integer) IS
  'DBL-0270: Drain deferred card sync only (fast empty exit). Auto-apply backlog: maintenance sweep cron.';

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

CREATE OR REPLACE FUNCTION public.insurance_recon_reschedule_auto_apply_maintenance_cron()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_jobid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed — skipping insurance-recon-auto-apply-maintenance';
    RETURN;
  END IF;

  FOR v_jobid IN
    SELECT jobid FROM cron.job WHERE jobname = 'insurance-recon-auto-apply-maintenance-ist'
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  PERFORM cron.schedule(
    'insurance-recon-auto-apply-maintenance-ist',
    '*/15 * * * *',
    $cron$SELECT public.insurance_recon_auto_apply_maintenance_sweep(8, 120000);$cron$
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.payment_inbox_reschedule_sync_cron()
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
    SELECT jobid FROM cron.job WHERE jobname = 'payment-inbox-sync'
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  PERFORM cron.schedule(
    'payment-inbox-sync',
    '* * * * *',
    $cron$SELECT public.payment_inbox_sync_tick();$cron$
  );
END;
$$;

SELECT public.insurance_recon_reschedule_deferred_card_sync_cron();
SELECT public.insurance_recon_reschedule_auto_apply_maintenance_cron();
SELECT public.payment_inbox_reschedule_sync_cron();

DROP FUNCTION IF EXISTS public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer
);
DROP FUNCTION IF EXISTS public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer, boolean
);

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_reconciliation_list(
  p_module text,
  p_mode text,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_branch text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_voucher_search text DEFAULT NULL,
  p_limit integer DEFAULT 100,
  p_offset integer DEFAULT 0,
  p_include_total boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_rows jsonb;
  v_total bigint;
  v_mode text := lower(trim(p_mode));
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  IF p_module NOT IN ('mechanical', 'bodyshop') THEN
    RAISE EXCEPTION 'invalid module' USING ERRCODE = '22023';
  END IF;
  IF v_mode NOT IN ('cash', 'upi', 'card') THEN
    RAISE EXCEPTION 'invalid payment mode' USING ERRCODE = '22023';
  END IF;
  p_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 2000);
  p_offset := GREATEST(COALESCE(p_offset, 0), 0);

  IF p_module = 'mechanical' THEN
    WITH base AS (
      SELECT
        'mechanical'::text AS source_module,
        l.id AS source_line_id,
        l.voucher_no,
        l.amount,
        l.payment_mode,
        l.reference,
        public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) AS export_date,
        e.branch,
        e.jc_number AS job_card,
        e.reg_number,
        i.invoice_number,
        e.owner_name AS customer_name,
        COALESCE(s.reconciliation_status, 'unreviewed') AS reconciliation_status,
        COALESCE(s.needs_busy_correction, false) AS needs_busy_correction,
        public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at) AS imported,
        (s.first_exported_at IS NOT NULL
          AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)) AS exported_unconfirmed
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
      LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = l.reception_entry_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s
        ON s.source_module = 'mechanical' AND s.source_line_id = l.id
      WHERE l.voided_at IS NULL
        AND lower(l.payment_mode) = v_mode
        AND l.voucher_no IS NOT NULL
        AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= public.accounts_busy_payment_cutoff()
        AND (p_from IS NULL OR public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= p_from)
        AND (p_to IS NULL OR public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) <= p_to)
        AND (p_branch IS NULL OR btrim(p_branch) = '' OR e.branch = p_branch)
        AND (p_voucher_search IS NULL OR btrim(p_voucher_search) = '' OR l.voucher_no ILIKE '%' || btrim(p_voucher_search) || '%')
        AND (p_status IS NULL OR COALESCE(s.reconciliation_status, 'unreviewed') = p_status)
    )
    SELECT
      CASE WHEN p_include_total THEN (SELECT count(*)::bigint FROM base) ELSE NULL::bigint END,
      (
        SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.export_date, t.voucher_no), '[]'::jsonb)
        FROM (
          SELECT * FROM base ORDER BY export_date, voucher_no LIMIT p_limit OFFSET p_offset
        ) t
      )
    INTO v_total, v_rows;
  ELSE
    WITH base AS (
      SELECT
        'bodyshop'::text AS source_module,
        l.id AS source_line_id,
        l.voucher_no,
        l.amount,
        l.payment_mode,
        l.reference,
        l.txn_date::date AS export_date,
        c.branch,
        c.job_card_no AS job_card,
        c.reg_number,
        NULLIF(btrim(st.invoice_number), '') AS invoice_number,
        c.customer_name,
        COALESCE(s.reconciliation_status, 'unreviewed') AS reconciliation_status,
        COALESCE(s.needs_busy_correction, false) AS needs_busy_correction,
        public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at) AS imported,
        (s.first_exported_at IS NOT NULL
          AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)) AS exported_unconfirmed
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
      LEFT JOIN public.bodyshop_settlements st ON st.repair_card_id = c.id
      LEFT JOIN public.accounts_busy_payment_voucher_state s
        ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
      WHERE NOT l.is_reversed
        AND lower(l.party) = 'customer'
        AND lower(l.line_type) = 'receipt'
        AND upper(l.component) = 'CUSTOMER'
        AND lower(l.payment_mode) = v_mode
        AND l.voucher_no IS NOT NULL
        AND l.txn_date::date >= public.accounts_busy_payment_cutoff()
        AND (p_from IS NULL OR l.txn_date::date >= p_from)
        AND (p_to IS NULL OR l.txn_date::date <= p_to)
        AND (p_branch IS NULL OR btrim(p_branch) = '' OR c.branch = p_branch)
        AND (p_voucher_search IS NULL OR btrim(p_voucher_search) = '' OR l.voucher_no ILIKE '%' || btrim(p_voucher_search) || '%')
        AND (p_status IS NULL OR COALESCE(s.reconciliation_status, 'unreviewed') = p_status)
    )
    SELECT
      CASE WHEN p_include_total THEN (SELECT count(*)::bigint FROM base) ELSE NULL::bigint END,
      (
        SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.export_date, t.voucher_no), '[]'::jsonb)
        FROM (
          SELECT * FROM base ORDER BY export_date, voucher_no LIMIT p_limit OFFSET p_offset
        ) t
      )
    INTO v_total, v_rows;
  END IF;

  RETURN jsonb_build_object(
    'total', COALESCE(v_total, -1),
    'rows', COALESCE(v_rows, '[]'::jsonb),
    'include_total', p_include_total
  );
END;
$$;

COMMENT ON FUNCTION public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer, boolean
) IS 'ACCOUNTS-005 BUSY reconciliation grid. DBL-0270: p_include_total=false skips full count on pagination.';

REVOKE ALL ON FUNCTION public.insurance_recon_auto_apply_maintenance_sweep(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_auto_apply_maintenance_sweep(integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer, boolean
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer, boolean
) TO authenticated, service_role;

COMMIT;