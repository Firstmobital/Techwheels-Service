DO $$
DECLARE
  v_rev text;
  v_empty jsonb;
  v_sched text;
BEGIN
  v_rev := public.insurance_recon_ingest_timeout_guard_revision();
  IF v_rev IS DISTINCT FROM '20261214-dbl-0204a' THEN
    RAISE EXCEPTION 'expected revision 20261214-dbl-0204a, got %', v_rev;
  END IF;

  v_empty := public.insurance_recon_drain_deferred_card_sync(10, 150000);
  IF coalesce(v_empty->>'outcome', '') <> 'empty' THEN
    RAISE EXCEPTION 'expected empty outcome on empty queue, got %', v_empty;
  END IF;

  SELECT schedule INTO v_sched
  FROM cron.job
  WHERE jobname = 'insurance-recon-deferred-card-sync-ist'
  LIMIT 1;

  IF v_sched IS DISTINCT FROM '*/3 * * * *' THEN
    RAISE EXCEPTION 'expected cron */3 * * * *, got %', v_sched;
  END IF;

  RAISE NOTICE 'DBL-0204a deferred sync checks passed: %', v_empty;
END $$;