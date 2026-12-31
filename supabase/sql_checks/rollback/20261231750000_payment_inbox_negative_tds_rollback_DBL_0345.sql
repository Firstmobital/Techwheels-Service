-- Rollback of DBL-0345: only a TDS above 0 is read again. Payments already posted stay on their files.
BEGIN;
DO $rb$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public._payment_inbox_disbursement_rows(boolean)'::regprocedure); o := d;
  d := replace(d, $b$        -- DBL-0345: a TDS printed as a deduction (-96.24) counts too, after any figure above 0
        SELECT public._payment_inbox_tds_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key ~* 'tds' AND q.key !~* '(rate|percent)' AND public._payment_inbox_tds_num(q.value) > 0
         ORDER BY coalesce(public._payment_inbox_num(q.value) > 0, false) DESC, q.key LIMIT 1) t ON true$b$,
$a$        SELECT public._payment_inbox_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key ~* 'tds' AND q.key !~* '(rate|percent)' AND public._payment_inbox_num(q.value) > 0 ORDER BY q.key LIMIT 1) t ON true$a$);
  IF d = o THEN RAISE EXCEPTION 'DBL-0345 is not in this function'; END IF;
  EXECUTE d;
END $rb$;
DROP FUNCTION public._payment_inbox_tds_num(jsonb);
COMMIT;
