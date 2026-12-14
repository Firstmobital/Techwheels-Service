-- DBL-0203 production checks (read-only assertions)
DO $$
DECLARE
  v_partial numeric;
  v_sbi_main numeric;
  v_shri_main numeric;
  v_rev text;
  v_payload jsonb;
BEGIN
  v_rev := public.insurance_recon_mailbox_capture_semantics_revision();
  IF v_rev IS DISTINCT FROM '20261214-dbl-0217' THEN
    RAISE EXCEPTION 'expected mailbox_capture_semantics revision 20261214-dbl-0217, got %', v_rev;
  END IF;

  SELECT coalesce(e.payload, '{}'::jsonb) || jsonb_build_object('match_key', e.match_key, 'claim_norm', e.claim_norm)
    INTO v_payload
    FROM public.insurance_recon_events e WHERE e.id = 6617;

  v_partial := public.insurance_recon_event_partial_component_inr(
    'MAIN', 'mailbox_evidence', true, 'bank_only_advice',
    NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    v_payload,
    NULL, NULL, false
  );
  IF coalesce(v_partial, 0) < 69382 - 0.02 THEN
    RAISE EXCEPTION 'event 6617 partial MAIN expected ~69382.64, got %', v_partial;
  END IF;

  v_sbi_main := public.sum_insurance_recon_effective_component('SBI General|MVO4400336', 'MAIN');
  IF coalesce(v_sbi_main, 0) < 69382 - 0.02 THEN
    RAISE EXCEPTION 'MVO4400336 effective MAIN expected ~69382.64, got %', v_sbi_main;
  END IF;

  v_shri_main := public.sum_insurance_recon_effective_component('Shriram General|100003127N0138677', 'MAIN');
  IF coalesce(v_shri_main, 0) < 41123 - 0.02 THEN
    RAISE EXCEPTION 'Shriram claim effective MAIN expected ~41123, got %', v_shri_main;
  END IF;

  IF to_regprocedure('public.insurance_recon_derive_mailbox_extract_semantics(jsonb,text,text,numeric)') IS NOT NULL THEN
    RAISE EXCEPTION '4-arg derive_mailbox_extract_semantics overload should be dropped';
  END IF;

  RAISE NOTICE 'DBL-0203 checks passed';
END $$;