-- DBL-0233d: Keep each drain RPC under typical PostgREST (~60s) gateway limits.

CREATE OR REPLACE FUNCTION public.psf_revenue_dms_drain_downstream_queue(
  p_limit integer DEFAULT 15,
  p_max_ms integer DEFAULT 45000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_jc text;
  v_processed integer := 0;
  v_ok integer := 0;
  v_err integer := 0;
  v_pending bigint;
  v_limit integer := greatest(1, least(coalesce(p_limit, 15), 50));
  v_budget_ms integer := greatest(5000, least(coalesce(p_max_ms, 45000), 55000));
BEGIN
  PERFORM set_config('statement_timeout', '58s', true);

  SELECT count(*) INTO v_pending
  FROM public.psf_revenue_dms_downstream_queue q
  WHERE q.completed_at IS NULL;

  IF coalesce(v_pending, 0) = 0 THEN
    RETURN jsonb_build_object(
      'revision', 'dbl-0233d',
      'outcome', 'empty',
      'pending', 0,
      'processed', 0
    );
  END IF;

  FOR v_jc IN
    SELECT q.job_card_number
    FROM public.psf_revenue_dms_downstream_queue q
    WHERE q.completed_at IS NULL
    ORDER BY q.requested_at ASC, q.job_card_number ASC
    LIMIT v_limit
  LOOP
    EXIT WHEN extract(epoch FROM (clock_timestamp() - v_started)) * 1000 >= v_budget_ms;
    v_processed := v_processed + 1;
    BEGIN
      PERFORM set_config('statement_timeout', '50s', true);
      PERFORM public.sync_bodyshop_invoice_account_from_dms(ARRAY[v_jc]);
      PERFORM public.reconcile_bodyshop_invoice_from_dms(ARRAY[v_jc]);
      PERFORM public.accounts_mechanical_assign_eligible_null_vouchers(NULL, v_jc);

      UPDATE public.psf_revenue_dms_downstream_queue
         SET completed_at = now(),
             last_error = NULL
       WHERE job_card_number = v_jc;

      v_ok := v_ok + 1;
    EXCEPTION
      WHEN OTHERS THEN
        v_err := v_err + 1;
        UPDATE public.psf_revenue_dms_downstream_queue
           SET attempt_count = attempt_count + 1,
               last_error = left(SQLERRM, 500)
         WHERE job_card_number = v_jc;
    END;
  END LOOP;

  SELECT count(*) INTO v_pending
  FROM public.psf_revenue_dms_downstream_queue q
  WHERE q.completed_at IS NULL;

  RETURN jsonb_build_object(
    'revision', 'dbl-0233d',
    'outcome', 'drained',
    'pending', coalesce(v_pending, 0),
    'processed', v_processed,
    'ok', v_ok,
    'errors', v_err,
    'elapsed_ms', round(extract(epoch FROM (clock_timestamp() - v_started)) * 1000)::integer
  );
END;
$$;

COMMENT ON FUNCTION public.psf_revenue_dms_drain_downstream_queue(integer, integer) IS
  'DBL-0233d: Gateway-safe drain (default 15 JCs / 45s). Cron may pass higher p_max_ms; HTTP clients should stay under ~55s.';

DO $$
DECLARE
  v_jobid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RETURN;
  END IF;
  FOR v_jobid IN SELECT jobid FROM cron.job WHERE jobname = 'psf-revenue-dms-downstream-drain-ist' LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;
  PERFORM cron.schedule(
    'psf-revenue-dms-downstream-drain-ist',
    '*/2 * * * *',
    $cron$SELECT public.psf_revenue_dms_drain_downstream_queue(20, 110000);$cron$
  );
END;
$$;