-- DBL-0345. Reads only made-up values. Run after 20261231750000_payment_inbox_negative_tds_DBL_0345.sql.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('-96.24'::jsonb, 96.24), ('"-276.00"', 276.00), ('"(1,276.50)"', 1276.50), ('"182-"', 182), ('"₹ 1,234/-"', 1234),
      ('216', 216), ('"Rs. 320.10"', 320.10), ('0', 0), ('"2%"', NULL), ('"NA"', NULL), ('""', NULL), ('null', NULL), ('{"a":1}', NULL)) AS t(v, want)
  LOOP
    IF public._payment_inbox_tds_num(r.v) IS DISTINCT FROM r.want THEN
      RAISE EXCEPTION 'FAIL TDS % expected % got %', r.v, r.want, public._payment_inbox_tds_num(r.v);
    END IF;
  END LOOP;
  IF pg_get_functiondef('public._payment_inbox_disbursement_rows(boolean)'::regprocedure) !~ '_payment_inbox_tds_num' THEN
    RAISE EXCEPTION 'FAIL the disbursement list does not use _payment_inbox_tds_num';
  END IF;
  RAISE NOTICE 'PASS payment inbox TDS';
END $$;
