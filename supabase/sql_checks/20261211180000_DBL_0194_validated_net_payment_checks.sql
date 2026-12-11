-- DBL-0194 validated net payment semantics (engine-only)

DO $$
DECLARE
  v_sem jsonb;
  v_main numeric;
  v_key text := 'New India|33170131260390000111';
BEGIN
  IF NOT public.insurance_recon_validated_net_payment_active() THEN
    RAISE EXCEPTION 'DBL-0194 inactive';
  END IF;

  SELECT public.insurance_recon_derive_validated_net_from_source_facts(
    jsonb_build_object(
      'source_facts', jsonb_build_object(
        'document_kind', 'original insurer NEFT instruction',
        'total_as_printed', '21,328.99',
        'source_rows', jsonb_build_array(
          jsonb_build_array('x', 'y', '33170131260390000111', '21328.99')
        )
      )
    ),
    '33170131260390000111'
  ) INTO v_sem;

  v_main := nullif(v_sem->>'main_inr', '')::numeric;
  IF abs(coalesce(v_main, 0) - 21328.99) > 0.02 THEN
    RAISE EXCEPTION 'validated net sample main expected 21328.99 got %', v_main;
  END IF;
  IF coalesce(v_sem->>'tds_inr', '') <> '' THEN
    RAISE EXCEPTION 'validated net must not fabricate tds';
  END IF;
  IF v_sem->>'engine_semantics_rule' <> 'validated_claim_net_payment_instruction' THEN
    RAISE EXCEPTION 'unexpected semantics rule %', v_sem->>'engine_semantics_rule';
  END IF;

  IF abs(
    public.sum_insurance_recon_engine_extracted_component(v_key, 'MAIN')
    - 21328.99
  ) > 0.05 THEN
    RAISE NOTICE 'prod/engine MAIN for % = % (expected ~21328.99 when event present)',
      v_key,
      public.sum_insurance_recon_engine_extracted_component(v_key, 'MAIN');
  END IF;
END $$;