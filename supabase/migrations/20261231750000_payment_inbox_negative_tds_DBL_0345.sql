-- DBL-0345. Payment Inbox, Disbursements: read the TDS that an insurer's advice prints as a deduction.
-- Some advices (Standard Chartered for Royal Sundaram, Go Digit, IFFCO Tokio) print TDS as -96.24, "-276.00" or (276.00).
-- Only figures above 0 were read, so the TDS stayed blank and payments were posted without it.
-- The list with the parameter is the one that reads the mails since DBL-0342 (payments in attached files), so it is the one changed.
-- A figure above 0 is still used first, so no payment that shows a TDS today changes.
-- Reads differently only; no data is changed and nothing is posted.
-- Rollback: supabase/sql_checks/rollback/20261231750000_payment_inbox_negative_tds_rollback_DBL_0345.sql
BEGIN;

CREATE OR REPLACE FUNCTION public._payment_inbox_tds_num(p jsonb)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN jsonb_typeof(p) = 'number' THEN abs((p #>> '{}')::numeric)
    WHEN jsonb_typeof(p) = 'string' THEN (
      SELECT (regexp_match(q.v, '[0-9]+(?:\.[0-9]+)?'))[1]::numeric
        FROM (SELECT regexp_replace(p #>> '{}', '(₹|INR|Rs\.?|,|/-|\s)', '', 'gi') AS v) q
       WHERE q.v ~ '^[-−–]?[0-9]+(\.[0-9]+)?$' OR q.v ~ '^[0-9]+(\.[0-9]+)?-$' OR q.v ~ '^\(-?[0-9]+(\.[0-9]+)?\)$')
  END
$function$;
REVOKE ALL ON FUNCTION public._payment_inbox_tds_num(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._payment_inbox_tds_num(jsonb) TO service_role;

DO $mig$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public._payment_inbox_disbursement_rows(boolean)'::regprocedure); o := d;
  d := replace(d, $a$        SELECT public._payment_inbox_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key ~* 'tds' AND q.key !~* '(rate|percent)' AND public._payment_inbox_num(q.value) > 0 ORDER BY q.key LIMIT 1) t ON true$a$,
$b$        -- DBL-0345: a TDS printed as a deduction (-96.24) counts too, after any figure above 0
        SELECT public._payment_inbox_tds_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key ~* 'tds' AND q.key !~* '(rate|percent)' AND public._payment_inbox_tds_num(q.value) > 0
         ORDER BY coalesce(public._payment_inbox_num(q.value) > 0, false) DESC, q.key LIMIT 1) t ON true$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: tds'; END IF;
  EXECUTE d;
END $mig$;
COMMIT;
