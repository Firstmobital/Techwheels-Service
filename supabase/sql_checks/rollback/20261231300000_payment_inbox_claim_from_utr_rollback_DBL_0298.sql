-- Rollback of DBL-0298: a payment mail without a claim no. no longer takes the claim from another mail with the same UTR.
-- Payments already posted stay on their files.
BEGIN;
DO $rb$
DECLARE d text; a integer; b integer;
BEGIN
  d := pg_get_functiondef('public._payment_inbox_disbursement_rows()'::regprocedure);
  a := position('  ), x1 AS MATERIALIZED (' in d); b := position('  ), keyed AS (' in d);
  IF a = 0 OR b < a THEN RAISE EXCEPTION 'DBL-0298 is not in this function'; END IF;
  d := left(d, a - 1) || substr(d, b);
  d := replace(d, $a$ ev.f ->> 'settlement_reference' AS settle_ref,$a$, '');
  d := replace(d, '  ), x0 AS (', '  ), x AS (');
  EXECUTE d;
END $rb$;
COMMIT;
