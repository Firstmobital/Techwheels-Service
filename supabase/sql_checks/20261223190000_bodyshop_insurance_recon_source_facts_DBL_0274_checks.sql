-- DBL-0274 smoke: mailbox source_facts → engine main_inr

DO $$
DECLARE
  v_pay jsonb;
  v_main numeric;
BEGIN
  IF public.insurance_recon_mailbox_capture_semantics_revision() <> '20261223-dbl-0274' THEN
    RAISE EXCEPTION 'expected semantics revision 20261223-dbl-0274';
  END IF;

  v_pay := public.insurance_recon_apply_source_facts_semantics_dbl0274(
    jsonb_build_object(
      'parse_status', 'parsed',
      'source_facts', jsonb_build_object(
        'claim_line_inr', 20463,
        'tds_inr', 16,
        'remittance_amount_inr', 20447
      )
    ),
    'bank_payee_advice',
    'PT01050863',
    ''
  );
  v_main := nullif(v_pay ->> 'main_inr', '')::numeric;
  IF coalesce(v_main, 0) < 20446 OR coalesce(v_main, 0) > 20448 THEN
    RAISE EXCEPTION 'bank payee semantics failed: %', v_main;
  END IF;

  v_pay := public.insurance_recon_apply_source_facts_semantics_dbl0274(
    jsonb_build_object(
      'parse_status', 'parsed',
      'source_facts', jsonb_build_object(
        'net_printed_inr', 12199.4,
        'gst_printed_inr', 1893.12,
        'tds_printed_inr', -211
      )
    ),
    'insurer_payment_advice',
    '202601643712',
    ''
  );
  IF nullif(v_pay ->> 'main_inr', '')::numeric < 12199 THEN
    RAISE EXCEPTION 'digit insurer_payment_advice main missing';
  END IF;

  RAISE NOTICE 'PASS DBL-0274 source_facts semantics smoke';
END;
$$;