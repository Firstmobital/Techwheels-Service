-- DBL-0386: a car with several losses. The Payment Inbox shows every claim no. of the car, and the right one can be saved on the file.
--
-- 1. bodyshop_card_other_claims (DBL-0383) keeps the claim no. as written and who saved it.
-- 2. The file JSON has other_claims; the lists have car_files (the other files of the same car). Searches find a second claim no.
-- 3. DO mails match a file by its second claim no., as payments already do. A DO on the file that is the sum of its claims counts as applied.
-- 4. payment_inbox_car_claims: all claims of a car, from the files, the mails and the insurance portal (TMI) list.
--    payment_inbox_save_claim: saves a second claim no., corrects the claim no., or takes a second one off. Written to audit_logs.
--    bodyshop_card_claims: the same claims without money, for the car page.
ALTER TABLE public.bodyshop_card_other_claims ADD COLUMN IF NOT EXISTS claim_no text;
ALTER TABLE public.bodyshop_card_other_claims ADD COLUMN IF NOT EXISTS created_by text;
COMMENT ON COLUMN public.bodyshop_card_other_claims.claim_no IS 'DBL-0386: the claim no. as the insurer writes it. Empty for older rows: show claim_norm.';
CREATE INDEX IF NOT EXISTS bodyshop_card_other_claims_card_idx ON public.bodyshop_card_other_claims (repair_card_id);

-- The same key as in _payment_inbox_cards: Universal Sompo's payment mails leave out the /00001
CREATE OR REPLACE FUNCTION public._payment_inbox_claim_key(p_claim text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT regexp_replace(public.normalize_insurance_claim_no(p_claim), '^(CL\d{8})0000\d$', '\1')
$function$;

CREATE OR REPLACE FUNCTION public._payment_inbox_other_claims(p_card_id integer)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(coalesce(o.claim_no, o.claim_norm) ORDER BY o.created_at, o.claim_norm), '[]'::jsonb)
    FROM public.bodyshop_card_other_claims o WHERE o.repair_card_id = p_card_id
$function$;

-- Every claim no. of a car: on its files, in the mails and in the insurance portal list.
CREATE OR REPLACE FUNCTION public._payment_inbox_car_claims(p_reg text)
 RETURNS TABLE(claim_key text, claim_no text, insurer text, first_mail timestamptz, last_mail timestamptz, mails integer, loss_date date, files jsonb)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH k AS (SELECT public.insurance_recon_reg_norm_for_card_link(p_reg) AS reg
  ), cards AS MATERIALIZED (
    SELECT c.id, c.job_card_no, c.claim_intimation_no, c.insurance_company, coalesce(c.received_at, c.created_at) AS received_at
      FROM public.bodyshop_repair_cards c, k
     WHERE k.reg <> '' AND public._recon_reg_norm(c.reg_number) = k.reg AND coalesce(c.overall_status, '') <> 'cancelled'
  ), src AS (
    SELECT c.claim_intimation_no AS claim, c.insurance_company AS insurer, NULL::timestamptz AS at, NULL::date AS loss, c.id AS card_id, false AS second, 1 AS rank
      FROM cards c WHERE NOT public.insurance_recon_claim_intimation_is_placeholder(c.claim_intimation_no)
    UNION ALL
    SELECT coalesce(o.claim_no, o.claim_norm), c.insurance_company, NULL, NULL, c.id, true, 2
      FROM cards c JOIN public.bodyshop_card_other_claims o ON o.repair_card_id = c.id
    UNION ALL
    SELECT e.claim_raw, e.insurer, coalesce(public._payment_inbox_sent_at(e.email_subject, e.payload, e.source_email_received_at, e.email_date_ist, e.gmail_references), e.ingested_at),
           NULL, NULL, NULL, 4
      FROM k JOIN public.insurance_recon_events e ON public._recon_reg_norm(e.vehicle) = k.reg
     WHERE k.reg <> '' AND e.effective_status = 'active' AND nullif(btrim(e.vehicle), '') IS NOT NULL AND e.claim_norm IS NOT NULL
    UNION ALL
    SELECT p.claim_no, p.insurer, m.mail_at, NULL, NULL, NULL, 4
      FROM k JOIN public.payment_inbox_attachment_payments p ON public._recon_reg_norm(p.vehicle) = k.reg
      JOIN public.payment_inbox_attachment_mails m ON m.message_id = p.message_id
     WHERE k.reg <> '' AND p.claim_norm IS NOT NULL
    UNION ALL
    SELECT t.ic_claim_number, t.ic_short_name, NULL, (t.accident_date AT TIME ZONE 'Asia/Kolkata')::date, NULL, NULL, 3
      FROM k JOIN public.tmi_claim_status_records t ON t.veh_regist_key = k.reg WHERE k.reg <> '' AND t.is_our_workshop
  ), s AS (
    SELECT public._payment_inbox_claim_key(src.claim) AS key, src.* FROM src
  )
  SELECT s.key, (array_agg(s.claim ORDER BY s.rank))[1], (array_agg(s.insurer ORDER BY s.rank) FILTER (WHERE s.insurer <> ''))[1],
         min(s.at), max(s.at), count(s.at)::integer, max(s.loss),
         coalesce(jsonb_agg(DISTINCT jsonb_build_object('id', c.id, 'job_card_no', c.job_card_no, 'received_at', c.received_at, 'second', s.second))
                  FILTER (WHERE c.id IS NOT NULL), '[]'::jsonb)
    FROM s LEFT JOIN cards c ON c.id = s.card_id
   WHERE length(s.key) >= 6 AND s.key ~ '\d{4}'
   GROUP BY s.key
$function$;

CREATE OR REPLACE FUNCTION public.payment_inbox_car_claims(p_reg text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v jsonb; v_dos jsonb; v_pays jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  v_dos := public._payment_inbox_cached('do');
  v_pays := public._payment_inbox_cached('disbursements');
  WITH c AS MATERIALIZED (SELECT * FROM public._payment_inbox_car_claims(p_reg)
  ), d AS (
    SELECT public._payment_inbox_claim_key(x.claim_no) AS key, max(x.amount) AS amount
      FROM jsonb_to_recordset(v_dos) AS x(claim_no text, amount numeric) GROUP BY 1
  ), p AS (
    SELECT public._payment_inbox_claim_key(x.claim_no) AS key, sum(coalesce(x.net_amount, x.gst_amount)) AS paid
      FROM jsonb_to_recordset(v_pays) AS x(claim_no text, net_amount numeric, gst_amount numeric) GROUP BY 1
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('claim_no', c.claim_no, 'insurer', c.insurer, 'first_mail', c.first_mail, 'last_mail', c.last_mail, 'mails', c.mails,
                                               'loss_date', c.loss_date, 'files', c.files, 'do_amount', d.amount, 'paid', p.paid)
                            ORDER BY coalesce(c.loss_date::timestamptz, c.first_mail, (c.files #>> '{0,received_at}')::timestamptz) DESC NULLS LAST, c.claim_key), '[]'::jsonb)
    INTO v FROM c LEFT JOIN d ON d.key = c.claim_key LEFT JOIN p ON p.key = c.claim_key;
  RETURN v;
END $function$;

-- The car page: who may see the repair file sees the claims, without money.
CREATE OR REPLACE FUNCTION public.bodyshop_card_claims(p_repair_card_id integer)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.bodyshop_settlement_can_view(p_repair_card_id) THEN RETURN NULL; END IF;
  SELECT jsonb_build_object('second', public._payment_inbox_other_claims(c.id),
           'car', (SELECT coalesce(jsonb_agg(jsonb_build_object('claim_no', x.claim_no, 'insurer', x.insurer, 'first_mail', x.first_mail, 'loss_date', x.loss_date, 'files', x.files)
                                             ORDER BY coalesce(x.loss_date::timestamptz, x.first_mail) DESC NULLS LAST, x.claim_key), '[]'::jsonb)
                     FROM public._payment_inbox_car_claims(c.reg_number) x))
    INTO v FROM public.bodyshop_repair_cards c WHERE c.id = p_repair_card_id;
  RETURN v;
END $function$;

-- p_mode: second = one more claim no. of this repair, correct = the claim no. on the file was wrong, remove = take a second claim no. off.
CREATE OR REPLACE FUNCTION public.payment_inbox_save_claim(p_repair_card_id integer, p_claim_no text, p_mode text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET row_security TO 'off'
AS $function$
DECLARE
  v_card public.bodyshop_repair_cards%ROWTYPE; v_no text := btrim(p_claim_no); v_key text := public._payment_inbox_claim_key(p_claim_no);
  v_other text; v_actor text; v_own boolean;
BEGIN
  PERFORM public._payment_inbox_require(true);
  IF p_mode IS NULL OR p_mode NOT IN ('second', 'correct', 'remove') THEN RAISE EXCEPTION 'unknown mode' USING ERRCODE = '22023'; END IF;
  IF length(coalesce(v_key, '')) < 6 OR v_key !~ '\d{4}' OR public.insurance_recon_claim_intimation_is_placeholder(v_no) THEN
    RAISE EXCEPTION 'This is not a claim no.' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_advisory_xact_lock(883432, hashtext(v_key));
  SELECT * INTO v_card FROM public.bodyshop_repair_cards WHERE id = p_repair_card_id FOR UPDATE;
  IF NOT FOUND OR coalesce(v_card.overall_status, '') = 'cancelled' THEN
    RAISE EXCEPTION 'Repair file not found or cancelled' USING ERRCODE = 'P0002';
  END IF;

  IF p_mode = 'remove' THEN
    DELETE FROM public.bodyshop_card_other_claims o
     WHERE o.repair_card_id = p_repair_card_id AND public._payment_inbox_claim_key(o.claim_norm) = v_key;
    IF NOT FOUND THEN RAISE EXCEPTION 'This second claim no. is not on the file any more' USING ERRCODE = 'P0002'; END IF;
  ELSE
    -- one claim no. belongs to one file
    SELECT coalesce(c.reg_number, '') || ' · ' || coalesce(c.job_card_no, 'file ' || c.id) INTO v_other
      FROM public.bodyshop_repair_cards c
     WHERE c.id <> p_repair_card_id AND coalesce(c.overall_status, '') <> 'cancelled'
       AND (public._payment_inbox_claim_key(c.claim_intimation_no) = v_key
            OR EXISTS (SELECT 1 FROM public.bodyshop_card_other_claims o WHERE o.repair_card_id = c.id AND public._payment_inbox_claim_key(o.claim_norm) = v_key))
     LIMIT 1;
    IF v_other IS NOT NULL THEN
      RAISE EXCEPTION 'Claim no. % is already on % · choose that file', v_no, v_other USING ERRCODE = '23505';
    END IF;
    v_own := coalesce(public._payment_inbox_claim_key(v_card.claim_intimation_no) = v_key, false);
    IF v_own THEN RAISE EXCEPTION 'This claim no. is already on the file' USING ERRCODE = '23505'; END IF;

    IF p_mode = 'second' AND NOT public.insurance_recon_claim_intimation_is_placeholder(v_card.claim_intimation_no) THEN
      SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
      -- a row left by a cancelled file gives way
      INSERT INTO public.bodyshop_card_other_claims AS o (claim_norm, repair_card_id, note, claim_no, created_by)
      VALUES (v_key, p_repair_card_id, 'Second claim no., saved in the Payment Inbox', v_no, v_actor)
      ON CONFLICT (claim_norm) DO UPDATE SET repair_card_id = excluded.repair_card_id, note = excluded.note, claim_no = excluded.claim_no,
        created_by = excluded.created_by, created_at = now();
    ELSE
      -- correct, or a file that had no claim no.
      DELETE FROM public.bodyshop_card_other_claims o WHERE public._payment_inbox_claim_key(o.claim_norm) = v_key;
      PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
      UPDATE public.bodyshop_repair_cards SET claim_intimation_no = v_no, updated_at = now() WHERE id = p_repair_card_id;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (auth.uid(), 'payment_inbox_claim_' || p_mode, 'bodyshop_repair_card', p_repair_card_id::text,
          jsonb_build_object('claim_no', v_no, 'before', v_card.claim_intimation_no));
  RETURN public._payment_inbox_card_json(p_repair_card_id);
END $function$;

REVOKE ALL ON FUNCTION public._payment_inbox_claim_key(text), public._payment_inbox_other_claims(integer), public._payment_inbox_car_claims(text),
  public.payment_inbox_car_claims(text), public.bodyshop_card_claims(integer),
  public.payment_inbox_save_claim(integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_inbox_car_claims(text), public.bodyshop_card_claims(integer), public.payment_inbox_save_claim(integer, text, text) TO authenticated, service_role;

-- The functions that change in a few places only.
DO $do$
DECLARE
  r record; d text; n integer; i integer;
  cars text := $x$cars AS MATERIALIZED (  -- DBL-0386
    SELECT c.id, public._recon_reg_norm(c.reg_number) AS reg, coalesce(c.received_at, c.created_at) AS received_at
      FROM public.bodyshop_repair_cards c WHERE coalesce(c.overall_status, '') <> 'cancelled' AND c.reg_number ~ '\d'
  ), s AS ($x$;
  cars_json text := $x$'car_files', (SELECT coalesce(jsonb_agg(public._payment_inbox_card_json(k.id) ORDER BY k.received_at DESC), '[]'::jsonb) FROM cars k
             WHERE k.reg = public.insurance_recon_reg_norm_for_card_link(pg.vehicle) AND k.reg <> '' AND k.id IS DISTINCT FROM pg.card_id)$x$;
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
  ) AS f(sig, parts) LOOP
    d := pg_get_functiondef(('public.' || r.sig)::regprocedure);
    IF d ~ 'DBL-0386|_payment_inbox_other_claims' THEN CONTINUE; END IF;
    n := cardinality(r.parts) / 2;
    FOR i IN 1..n LOOP
      IF length(d) - length(replace(d, r.parts[2 * i - 1], '')) <> length(r.parts[2 * i - 1]) THEN
        RAISE EXCEPTION 'DBL-0386: % has changed (part %)', r.sig, i;
      END IF;
      d := replace(d, r.parts[2 * i - 1], r.parts[2 * i]);
    END LOOP;
    EXECUTE d;
  END LOOP;
END $do$;
