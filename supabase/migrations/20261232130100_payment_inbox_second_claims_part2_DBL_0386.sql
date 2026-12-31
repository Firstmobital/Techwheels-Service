-- DBL-0386, part 2: the car no. of a row is worked out once (the lists took 7 s, now 0.1 s), and a payment for a second claim no.
-- is not "posted" only because the first claim of the file is paid.
DO $do$
DECLARE
  r record; d text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('payment_inbox_list_dos(text,text,integer,integer,boolean)',
     'k.reg = public.insurance_recon_reg_norm_for_card_link(pg.vehicle)', 'k.reg = (SELECT public.insurance_recon_reg_norm_for_card_link(pg.vehicle))'),
    ('payment_inbox_list_disbursements(text,text,integer,integer,boolean)',
     'k.reg = public.insurance_recon_reg_norm_for_card_link(pg.vehicle)', 'k.reg = (SELECT public.insurance_recon_reg_norm_for_card_link(pg.vehicle))'),
    ('_payment_inbox_disbursement_rows(boolean)',
     $x$WHEN s.do_payment_status = 'received' AND NOT public._payment_inbox_do_from_payment(j.file_id)$x$,
     $x$WHEN s.do_payment_status = 'received' AND NOT public._payment_inbox_do_from_payment(j.file_id)
                -- DBL-0386: a second claim no. that a person saved is another loss: its payment is not covered by the first one
                AND NOT EXISTS (SELECT 1 FROM public.bodyshop_card_other_claims oc WHERE oc.claim_norm = j.claim_norm AND oc.repair_card_id = j.file_id AND oc.created_by IS NOT NULL)$x$)
  ) AS f(sig, a, b) LOOP
    d := pg_get_functiondef(('public.' || r.sig)::regprocedure);
    IF position(r.b in d) > 0 THEN CONTINUE; END IF;
    IF length(d) - length(replace(d, r.a, '')) <> length(r.a) THEN RAISE EXCEPTION 'DBL-0386: % has changed', r.sig; END IF;
    EXECUTE replace(d, r.a, r.b);
  END LOOP;
END $do$;
