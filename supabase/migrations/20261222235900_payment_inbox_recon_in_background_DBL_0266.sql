-- DBL-0266 — Payment Inbox: "canceling statement due to statement timeout" when a DO is applied.
-- Every change of a settlement re-runs the insurance mail reconciliation of the file inside the same request, twice (settlement
-- trigger and repair card trigger): 3 to 13 seconds against the 8 second limit. For Payment Inbox writes that work is now queued
-- and done within a minute by its own job. All other screens work as before.
-- The reconciliation also put a DO confirmed in the Payment Inbox back to its own figure; a confirmed DO now stays.
-- Rollback: supabase/sql_checks/rollback/20261222235900_payment_inbox_recon_in_background_rollback_DBL_0266.sql
BEGIN;

CREATE TABLE IF NOT EXISTS public.payment_inbox_recon_queue (
  repair_card_id integer PRIMARY KEY,
  requested_at   timestamptz NOT NULL DEFAULT now(),
  attempts       integer NOT NULL DEFAULT 0,
  last_error     text
);
ALTER TABLE public.payment_inbox_recon_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_inbox_recon_queue FROM PUBLIC, anon, authenticated;

-- Every Payment Inbox write starts here with true.
CREATE OR REPLACE FUNCTION public._payment_inbox_require(p_modify boolean)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_modify AND NOT public.accounts_can_modify() THEN
    RAISE EXCEPTION 'permission denied: requires Accounts modify' USING ERRCODE = '42501';
  ELSIF NOT p_modify AND NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires Accounts access' USING ERRCODE = '42501';
  END IF;
  IF p_modify THEN PERFORM set_config('bodyshop.insurance_recon_defer', '1', true); END IF;
END $$;

DO $mig$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public.bodyshop_insurance_recon_schedule_card_recon(integer,text,boolean)'::regprocedure); o := d;
  IF position('insurance_recon_defer' in d) = 0 THEN
    d := replace(d, $a$  PERFORM pg_advisory_xact_lock(883421, p_repair_card_id);
$a$, $b$  -- DBL-0266: Payment Inbox writes leave the reconciliation to payment_inbox_recon_tick.
  IF p_run_auto_sync AND coalesce(current_setting('bodyshop.insurance_recon_defer', true), '') = '1' THEN
    INSERT INTO public.payment_inbox_recon_queue (repair_card_id) VALUES (p_repair_card_id)
    ON CONFLICT (repair_card_id) DO UPDATE SET requested_at = now(), attempts = 0, last_error = NULL;
    RETURN jsonb_build_object('outcome', 'deferred', 'repair_card_id', p_repair_card_id);
  END IF;

  PERFORM pg_advisory_xact_lock(883421, p_repair_card_id);
$b$);
    IF d = o THEN RAISE EXCEPTION 'anchor missing'; END IF;
    EXECUTE d;
  END IF;
END $mig$;

DO $mig$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public._bodyshop_insurance_recon_capture_do(integer,numeric)'::regprocedure); o := d;
  IF position('payment_inbox_do_actions' in d) = 0 THEN
    d := replace(d, $a$  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
$a$, $b$  -- DBL-0266: a DO that a person confirmed in the Payment Inbox stays, until it is undone there or changed on the file.
  IF EXISTS (SELECT 1 FROM public.payment_inbox_do_actions a JOIN public.bodyshop_settlements s ON s.repair_card_id = a.repair_card_id
              WHERE a.repair_card_id = p_repair_card_id AND a.action = 'applied' AND a.undone_at IS NULL AND s.do_amount = a.amount) THEN
    RETURN;
  END IF;
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
$b$);
    IF d = o THEN RAISE EXCEPTION 'anchor missing'; END IF;
    EXECUTE d;
  END IF;
END $mig$;

-- One file at a time, each in its own transaction, so that no lock is held for long.
CREATE OR REPLACE PROCEDURE public.payment_inbox_recon_tick()
LANGUAGE plpgsql AS $$
DECLARE v_card integer; v_at timestamptz; v_err text; n integer := 0;
BEGIN
  LOOP
    n := n + 1;
    SELECT x.repair_card_id, x.requested_at INTO v_card, v_at FROM public.payment_inbox_recon_queue x
     WHERE x.attempts < 5 ORDER BY x.attempts, x.requested_at LIMIT 1;
    EXIT WHEN v_card IS NULL;
    v_err := NULL;
    BEGIN
      PERFORM public.bodyshop_insurance_recon_schedule_card_recon(v_card, NULL, true);
    EXCEPTION WHEN OTHERS THEN v_err := left(SQLERRM, 300);
    END;
    IF v_err IS NULL THEN  -- a newer change of the same file stays in the queue
      DELETE FROM public.payment_inbox_recon_queue WHERE repair_card_id = v_card AND requested_at = v_at;
    ELSE
      UPDATE public.payment_inbox_recon_queue SET attempts = attempts + 1, last_error = v_err WHERE repair_card_id = v_card;
    END IF;
    COMMIT;
    EXIT WHEN n >= 6 OR v_err IS NOT NULL;
  END LOOP;
END $$;
REVOKE ALL ON PROCEDURE public.payment_inbox_recon_tick() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('payment-inbox-recon', '* * * * *', 'CALL public.payment_inbox_recon_tick()');

COMMIT;
