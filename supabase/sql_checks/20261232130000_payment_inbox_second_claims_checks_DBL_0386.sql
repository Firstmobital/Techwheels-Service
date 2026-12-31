-- Checks for DBL-0386 (read only). Every row must say true.
WITH d AS MATERIALIZED (SELECT * FROM public._payment_inbox_do_rows())
SELECT 'only the three app functions are open, not to anon' AS check_name, bool_and(
         has_function_privilege('authenticated', p.oid, 'EXECUTE') = (p.proname !~ '^_') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) AS ok
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('payment_inbox_save_claim', 'payment_inbox_car_claims', 'bodyshop_card_claims',
    '_payment_inbox_car_claims', '_payment_inbox_other_claims', '_payment_inbox_claim_key')
UNION ALL SELECT 'a claim no. is on one file only', NOT EXISTS (
  SELECT 1 FROM public.bodyshop_card_other_claims o JOIN public._payment_inbox_cards() c ON c.claim_norm = public._payment_inbox_claim_key(o.claim_norm) AND c.card_id <> o.repair_card_id)
UNION ALL SELECT 'no DO of a second claim is without its file', NOT EXISTS (
  SELECT 1 FROM d JOIN public.bodyshop_card_other_claims o ON o.claim_norm = d.claim_norm WHERE d.state = 'no_file')
UNION ALL SELECT 'the fingerprint sees second claims', pg_get_functiondef('public._payment_inbox_fingerprint(text)'::regprocedure) ~ 'bodyshop_card_other_claims'
UNION ALL SELECT 'files show their second claims', NOT EXISTS (
  SELECT 1 FROM public.bodyshop_card_other_claims o WHERE jsonb_array_length(public._payment_inbox_card_json(o.repair_card_id) -> 'other_claims') = 0);
