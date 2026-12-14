-- DBL-0218 checks (extends DBL-0217 golden cases + perf helpers present)
DO $$
DECLARE
  v_rev text;
  v_inv text;
  v_main numeric;
  v_card integer;
  v_t0 timestamptz;
  v_ms numeric;
BEGIN
  v_rev := public.insurance_recon_identity_resolver_revision();
  IF v_rev IS DISTINCT FROM '20261214-dbl-0218' THEN
    RAISE EXCEPTION 'expected identity revision 20261214-dbl-0218, got %', v_rev;
  END IF;

  v_t0 := clock_timestamp();
  PERFORM public.insurance_recon_mailbox_invoice_for_vrn(
    public._recon_reg_norm('RJ45CH5128')
  );
  v_ms := extract(epoch FROM (clock_timestamp() - v_t0)) * 1000;
  IF v_ms > 15000 THEN
    RAISE EXCEPTION 'mailbox_invoice_for_vrn RJ45CH5128 took % ms (limit 15000)', v_ms;
  END IF;

  SELECT invoice INTO v_inv
  FROM public.insurance_recon_resolve_match_identity('Tata AIG|TP20043762') i;
  IF coalesce(v_inv, '') IS DISTINCT FROM 'IMBTAI2627011563' THEN
    RAISE EXCEPTION 'TP20043762 identity invoice expected IMBTAI2627011563, got %', v_inv;
  END IF;

  v_main := coalesce(public.sum_insurance_recon_effective_component('Tata AIG|TP20043762', 'MAIN'), 0);
  IF v_main < 45869 - 0.05 THEN
    RAISE EXCEPTION 'TP20043762 effective MAIN expected ~45869.3, got %', v_main;
  END IF;

  v_card := public.insurance_recon_match_repair_card_id(
    'Tata AIG', 'TP20043762', 'RJ45CH5128', 'IMBTAI2627011563', NULL, 45, 'Tata AIG|TP20043762'
  );
  IF v_card IS DISTINCT FROM 1384 THEN
    RAISE EXCEPTION 'TP20043762 match_repair_card_id expected 1384, got %', v_card;
  END IF;

  IF to_regprocedure('public.refresh_insurance_recon_match_card_link_backfill_batch(integer,text)') IS NULL THEN
    RAISE EXCEPTION 'missing refresh_insurance_recon_match_card_link_backfill_batch';
  END IF;

  RAISE NOTICE 'DBL-0218 checks passed (mailbox % ms)', round(v_ms::numeric, 1);
END $$;