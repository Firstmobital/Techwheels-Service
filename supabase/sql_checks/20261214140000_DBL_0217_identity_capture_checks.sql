-- DBL-0217 checks
DO $$
DECLARE
  v_rev text;
  v_sem text;
  v_inv text;
  v_main numeric;
  v_semantics jsonb;
  v_card integer;
BEGIN
  v_rev := public.insurance_recon_identity_resolver_revision();
  IF v_rev NOT IN ('20261214-dbl-0217', '20261214-dbl-0218') THEN
    RAISE EXCEPTION 'expected identity revision dbl-0217/0218, got %', v_rev;
  END IF;

  v_sem := public.insurance_recon_mailbox_capture_semantics_revision();
  IF v_sem IS DISTINCT FROM '20261214-dbl-0217' THEN
    RAISE EXCEPTION 'expected semantics revision 20261214-dbl-0217, got %', v_sem;
  END IF;

  SELECT invoice INTO v_inv
  FROM public.insurance_recon_resolve_match_identity('Tata AIG|TP20043762') i;

  IF coalesce(v_inv, '') IS DISTINCT FROM 'IMBTAI2627011563' THEN
    RAISE EXCEPTION 'TP20043762 identity invoice expected IMBTAI2627011563, got %', v_inv;
  END IF;

  v_main := coalesce(public.sum_insurance_recon_effective_component('Tata AIG|TP20043762', 'MAIN'), 0);
  IF v_main < 45869 - 0.05 THEN
    RAISE EXCEPTION 'TP20043762 effective MAIN expected ~45869.3 after semantics, got %', v_main;
  END IF;

  v_semantics := public.insurance_recon_derive_mailbox_extract_semantics(
    (SELECT e.payload->'extracted_payment' FROM public.insurance_recon_events e WHERE e.id = 7102),
    'insurer_full_and_final_payment_advice',
  NULL, NULL, 'TP20043762');
  IF coalesce((v_semantics->>'main_inr')::numeric, 0) < 45869 - 0.05 THEN
    RAISE EXCEPTION 'event 7102 semantics main_inr expected ~45869.3, got %', v_semantics->>'main_inr';
  END IF;

  v_card := public.insurance_recon_match_repair_card_id(
    'Tata AIG', 'TP20043762', 'RJ45CH5128', 'IMBTAI2627011563', NULL, 45, 'Tata AIG|TP20043762'
  );
  IF v_card IS DISTINCT FROM 1384 THEN
    RAISE EXCEPTION 'TP20043762 match_repair_card_id expected 1384, got %', v_card;
  END IF;

  IF coalesce(public.sum_insurance_recon_effective_component('SBI General|MVO4400336', 'MAIN'), 0) < 69382 - 0.05 THEN
    RAISE EXCEPTION 'SBI MVO4400336 MAIN regression failed';
  END IF;

  RAISE NOTICE 'DBL-0217 checks passed';
END $$;