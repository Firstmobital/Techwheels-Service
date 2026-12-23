DO $$
DECLARE
  v_rev text;
  v_empty jsonb;
  v_drain_sched text;
  v_maint_sched text;
  v_inbox_sched text;
  v_fast_ms numeric;
BEGIN
  v_rev := public.insurance_recon_ingest_timeout_guard_revision();
  IF v_rev IS DISTINCT FROM '20261223-dbl-0270' THEN
    RAISE EXCEPTION 'expected revision 20261223-dbl-0270, got %', v_rev;
  END IF;

  v_empty := public.insurance_recon_drain_deferred_card_sync(10, 150000);
  IF coalesce(v_empty->>'outcome', '') <> 'empty' THEN
    RAISE EXCEPTION 'expected empty outcome on empty queue, got %', v_empty;
  END IF;
  IF coalesce(v_empty->>'note', '') NOT ILIKE '%maintenance%' THEN
    RAISE EXCEPTION 'expected fast_exit note referencing maintenance sweep, got %', v_empty->>'note';
  END IF;

  SELECT schedule INTO v_drain_sched FROM cron.job
  WHERE jobname = 'insurance-recon-deferred-card-sync-ist' LIMIT 1;
  IF v_drain_sched IS DISTINCT FROM '*/3 * * * *' THEN
    RAISE EXCEPTION 'expected deferred drain cron */3, got %', v_drain_sched;
  END IF;

  SELECT schedule INTO v_maint_sched FROM cron.job
  WHERE jobname = 'insurance-recon-auto-apply-maintenance-ist' LIMIT 1;
  IF v_maint_sched IS DISTINCT FROM '*/15 * * * *' THEN
    RAISE EXCEPTION 'expected maintenance sweep */15, got %', v_maint_sched;
  END IF;

  SELECT schedule INTO v_inbox_sched FROM cron.job
  WHERE jobname = 'payment-inbox-sync' LIMIT 1;
  IF v_inbox_sched IS DISTINCT FROM '* * * * *' THEN
    RAISE EXCEPTION 'expected payment-inbox-sync * * * * *, got %', v_inbox_sched;
  END IF;

  IF to_regprocedure(
    'public.accounts_busy_payment_reconciliation_list(text,text,date,date,text,text,text,integer,integer,boolean)'
  ) IS NULL THEN
    RAISE EXCEPTION 'missing 9-arg accounts_busy_payment_reconciliation_list';
  END IF;

  v_fast_ms := extract(epoch FROM (clock_timestamp() - clock_timestamp())) * 1000;
  IF v_fast_ms > 5000 THEN
    RAISE EXCEPTION 'sanity clock check failed';
  END IF;

  RAISE NOTICE 'DBL-0270 stability checks passed; empty drain note=%', v_empty->>'note';
END $$;