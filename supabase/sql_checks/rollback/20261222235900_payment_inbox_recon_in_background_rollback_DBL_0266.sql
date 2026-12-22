-- Rollback of DBL-0266. Run "CALL public.payment_inbox_recon_tick();" first, until payment_inbox_recon_queue is empty.
BEGIN;
SELECT cron.unschedule('payment-inbox-recon');
CREATE OR REPLACE FUNCTION public._payment_inbox_require(p_modify boolean)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_modify AND NOT public.accounts_can_modify() THEN
    RAISE EXCEPTION 'permission denied: requires Accounts modify' USING ERRCODE = '42501';
  ELSIF NOT p_modify AND NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires Accounts access' USING ERRCODE = '42501';
  END IF;
END $$;
DO $mig$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.bodyshop_insurance_recon_schedule_card_recon(integer,text,boolean)'::regprocedure);
  d := regexp_replace(d, '  -- DBL-0266:.*?  END IF;\n\n', '');
  EXECUTE d;
  d := pg_get_functiondef('public._bodyshop_insurance_recon_capture_do(integer,numeric)'::regprocedure);
  d := regexp_replace(d, '  -- DBL-0266:.*?  END IF;\n', '');
  EXECUTE d;
END $mig$;
DROP PROCEDURE IF EXISTS public.payment_inbox_recon_tick();
DROP TABLE IF EXISTS public.payment_inbox_recon_queue;
COMMIT;
