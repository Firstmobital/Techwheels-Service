-- Rollback of DBL-0386 (not run). The functions go back first. Claim numbers already saved stay on the files:
--   select * from public.audit_logs where action like 'payment_inbox_claim_%';
-- The columns claim_no and created_by of bodyshop_card_other_claims are kept, so that nothing typed is lost.
DO $do$
DECLARE
  r record; d text; n integer; i integer;
  cars text := $x$cars AS MATERIALIZED (  -- DBL-0386
    SELECT c.id, public._recon_reg_norm(c.reg_number) AS reg, coalesce(c.received_at, c.created_at) AS received_at
      FROM public.bodyshop_repair_cards c WHERE coalesce(c.overall_status, '') <> 'cancelled' AND c.reg_number ~ '\d'
  ), s AS ($x$;
  cars_json text := $x$'car_files', (SELECT coalesce(jsonb_agg(public._payment_inbox_card_json(k.id) ORDER BY k.received_at DESC), '[]'::jsonb) FROM cars k
             WHERE k.reg = (SELECT public.insurance_recon_reg_norm_for_card_link(pg.vehicle)) AND k.reg <> '' AND k.id IS DISTINCT FROM pg.card_id)$x$;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('_payment_inbox_card_json(integer)', ARRAY[
      $x$'claim_no', c.claim_intimation_no, $x$, $x$'claim_no', c.claim_intimation_no, 'other_claims', public._payment_inbox_other_claims(c.id), $x$]),
    ('_payment_inbox_fingerprint(text)', ARRAY[
      $x$      (SELECT concat_ws(':', count(*), sum(hashint8(x.xmin::text::bigint))) FROM public.payment_inbox_do_actions x),$x$,
      $x$      (SELECT concat_ws(':', count(*), sum(hashint8(x.xmin::text::bigint))) FROM public.payment_inbox_do_actions x),
      (SELECT concat_ws(':', count(*), sum(hashint8(o.xmin::text::bigint))) FROM public.bodyshop_card_other_claims o),  -- DBL-0386$x$]),
    ('_payment_inbox_do_rows()', ARRAY[
      $x$    SELECT b.k, c.card_id, 100 AS score FROM best b JOIN cards c ON c.claim_norm = b.any_norm$x$,
      $x$    SELECT b.k, c.card_id, 100 AS score FROM best b JOIN cards c ON c.claim_norm = b.any_norm
    UNION ALL
    -- DBL-0386: a second claim no. of the file
    SELECT b.k, oc.repair_card_id, 98 FROM best b JOIN public.bodyshop_card_other_claims oc ON oc.claim_norm = public._payment_inbox_claim_key(b.any_norm)$x$,
      $x$  ), old_jobs AS MATERIALIZED ($x$,
      $x$  ), sums AS MATERIALIZED (  -- DBL-0386: a file with several claims has the sum of their DOs
    SELECT z.card_id, sum(z.amount) AS total FROM (
      SELECT t.card_id, b.any_norm, max(b.amount) AS amount FROM top t JOIN best b ON b.k = t.k
       WHERE t.score >= 90 AND b.any_norm IS NOT NULL AND b.amount > 0 GROUP BY 1, 2) z GROUP BY 1 HAVING count(*) > 1
  ), old_jobs AS MATERIALIZED ($x$,
      $x$b.amount IS NULL OR abs(ac.do_amount - b.amount) <= 1)$x$, $x$b.amount IS NULL OR abs(ac.do_amount - b.amount) <= 1 OR abs(ac.do_amount - sm.total) <= 1)$x$,
      $x$b.amount IS NULL OR abs(t.do_amount - b.amount) <= 1 THEN$x$, $x$b.amount IS NULL OR abs(t.do_amount - b.amount) <= 1 OR abs(t.do_amount - sm.total) <= 1 THEN$x$,
      $x$    LEFT JOIN cards ac ON ac.card_id = a.repair_card_id$x$,
      $x$    LEFT JOIN cards ac ON ac.card_id = a.repair_card_id
    LEFT JOIN sums sm ON sm.card_id = t.card_id AND t.score >= 90 AND (a.repair_card_id IS NULL OR a.repair_card_id = t.card_id)$x$]),
    ('payment_inbox_do_candidates(text,text)', ARRAY[
      $x$c.claim_intimation_no, s.invoice_number))) > 0$x$,
      $x$c.claim_intimation_no, s.invoice_number, public._payment_inbox_other_claims(c.id)))) > 0$x$]),
    ('payment_inbox_disbursement_candidates(bigint,text)', ARRAY[
      $x$coalesce(c.card_id = d.card_id OR c.claim_norm = v_claim, false) AS by_claim,$x$,
      $x$coalesce(c.card_id = d.card_id OR c.claim_norm = v_claim, false) AS by_claim,
      -- DBL-0386: say "Claim no." only when it is on the file
      coalesce(c.claim_norm = v_claim OR c.claim_digits = regexp_replace(v_claim, '\D', '', 'g')
               OR EXISTS (SELECT 1 FROM public.bodyshop_card_other_claims o WHERE o.repair_card_id = c.card_id AND o.claim_norm = v_claim), false) AS same_claim,$x$,
      $x$CASE WHEN by_claim THEN 'Claim no.' END$x$, $x$CASE WHEN same_claim THEN 'Claim no.' END$x$]),
    ('payment_inbox_list_dos(text,text,integer,integer,boolean)', ARRAY[
      $x$c.job_card_no, c.customer_name, c.reg_number
    FROM jsonb$x$, $x$c.job_card_no, c.customer_name, c.reg_number, c.claim_intimation_no AS file_claim
    FROM jsonb$x$,
      $x$  ), s AS ($x$, '  ), ' || cars,
      $x$job_card_no, customer_name, reg_number))) > 0$x$, $x$job_card_no, customer_name, reg_number, file_claim, public._payment_inbox_other_claims(card_id)))) > 0$x$,
      $x$'mail_dated', mail_dated,$x$, $x$'mail_dated', mail_dated, $x$ || cars_json || ',']),
    ('payment_inbox_list_disbursements(text,text,integer,integer,boolean)', ARRAY[
      $x$c.job_card_no, c.customer_name, c.reg_number FROM jsonb$x$, $x$c.job_card_no, c.customer_name, c.reg_number, c.claim_intimation_no AS file_claim FROM jsonb$x$,
      $x$  ), s AS ($x$, '  ), ' || cars,
      $x$job_card_no, customer_name, reg_number))) > 0$x$, $x$job_card_no, customer_name, reg_number, file_claim, public._payment_inbox_other_claims(card_id)))) > 0$x$,
      $x$- 'reg_number' - 'card_id'$x$, $x$- 'reg_number' - 'file_claim' - 'card_id'$x$,
      $x$jsonb_build_object('card', CASE$x$, $x$jsonb_build_object($x$ || cars_json || $x$, 'card', CASE$x$])
    ,('_payment_inbox_disbursement_rows(boolean)', ARRAY[
      $x$WHEN s.do_payment_status = 'received' AND NOT public._payment_inbox_do_from_payment(j.file_id)$x$,
      $x$WHEN s.do_payment_status = 'received' AND NOT public._payment_inbox_do_from_payment(j.file_id)
                -- DBL-0386: a second claim no. that a person saved is another loss: its payment is not covered by the first one
                AND NOT EXISTS (SELECT 1 FROM public.bodyshop_card_other_claims oc WHERE oc.claim_norm = j.claim_norm AND oc.repair_card_id = j.file_id AND oc.created_by IS NOT NULL)$x$])
  ) AS f(sig, parts) LOOP
    d := pg_get_functiondef(('public.' || r.sig)::regprocedure);
    IF d !~ 'DBL-0386|_payment_inbox_other_claims' THEN CONTINUE; END IF;
    n := cardinality(r.parts) / 2;
    FOR i IN REVERSE n..1 LOOP
      IF length(d) - length(replace(d, r.parts[2 * i], '')) <> length(r.parts[2 * i]) THEN
        RAISE EXCEPTION 'DBL-0386: % has changed (part %)', r.sig, i;
      END IF;
      d := replace(d, r.parts[2 * i], r.parts[2 * i - 1]);
    END LOOP;
    EXECUTE d;
  END LOOP;
END $do$;
DROP FUNCTION IF EXISTS public.payment_inbox_save_claim(integer, text, text);
DROP FUNCTION IF EXISTS public.payment_inbox_car_claims(text);
DROP FUNCTION IF EXISTS public.bodyshop_card_claims(integer);
DROP FUNCTION IF EXISTS public._payment_inbox_car_claims(text);
DROP FUNCTION IF EXISTS public._payment_inbox_other_claims(integer);
DROP FUNCTION IF EXISTS public._payment_inbox_claim_key(text);
