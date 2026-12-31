-- DBL-0344. Payment Inbox: what to do when an insurer's payment is not the DO amount.
-- One payment can be split: a part on its own file, parts on other files, and a part on hold until it is known where it belongs.
-- Everything is saved together, the parts must add up to the payment, and Undo takes back the whole split.
-- The DO amount and the customer's share never change here.
-- Moving money to another file is for admins when it is above a limit (₹5,000, payment_inbox_set_split_limit) or the insurer is another one.
-- Needs DBL-0301 (list cache, live since 2026-12-25) and DBL-0345, DBL-0346 and the payments in attached files (tables live since 2026-12-29).
-- Rollback: supabase/sql_checks/rollback/20261231780000_payment_inbox_difference_rollback_DBL_0344.sql
BEGIN;

ALTER TABLE public.payment_inbox_disbursement_actions
  ADD COLUMN IF NOT EXISTS split_group uuid,
  ADD COLUMN IF NOT EXISTS split_role text CONSTRAINT payment_inbox_disbursement_actions_split_role_check CHECK (split_role IN ('main', 'part', 'held')),
  ADD COLUMN IF NOT EXISTS pay_date date,
  ADD COLUMN IF NOT EXISTS pay_ref text;
ALTER TABLE public.payment_inbox_disbursement_actions DROP CONSTRAINT payment_inbox_disbursement_actions_action_check;
ALTER TABLE public.payment_inbox_disbursement_actions ADD CONSTRAINT payment_inbox_disbursement_actions_action_check CHECK (action IN ('posted', 'on_file', 'held'));
CREATE INDEX IF NOT EXISTS payment_inbox_disbursement_actions_split_idx ON public.payment_inbox_disbursement_actions (split_group) WHERE split_group IS NOT NULL;
COMMENT ON COLUMN public.payment_inbox_disbursement_actions.split_group IS 'DBL-0344: rows of one split payment. A held row is on no file: its amount is in main_amount.';

CREATE TABLE public.payment_inbox_split_settings (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  admin_above numeric NOT NULL DEFAULT 5000 CHECK (admin_above >= 0),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.payment_inbox_split_settings DEFAULT VALUES;
ALTER TABLE public.payment_inbox_split_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_inbox_split_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_inbox_split_settings TO service_role;

-- ── Functions that were there already ───────────────────────────────────────
CREATE FUNCTION pg_temp.patch(d text, a text, b text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'anchor missing or not single: %', left(a, 80); END IF;
  RETURN replace(d, a, b);
END $$;

DO $mig$
DECLARE d text;
BEGIN
  -- The list: a held amount counts as neither posted nor open, and the payment's own file is shown before the other files of a split.
  d := pg_get_functiondef('public._payment_inbox_disbursement_rows(boolean)'::regprocedure);
  d := pg_temp.patch(d, $a$(a.action = 'on_file' OR EXISTS$a$, $b$(a.action IN ('on_file', 'held') OR EXISTS$b$);
  d := pg_temp.patch(d, $a$a.created_by AS action_by, a.got,$a$, $b$a.created_by AS action_by, a.got, a.held,$b$);
  d := pg_temp.patch(d, $a$        SELECT max(x.id) AS id, (array_agg(x.action ORDER BY x.id DESC))[1] AS action, (array_agg(x.created_by ORDER BY x.id DESC))[1] AS created_by,
               (array_agg(x.repair_card_id ORDER BY x.id DESC))[1] AS repair_card_id, coalesce(sum(x.main_amount + x.gst_amount), 0) AS got
          FROM acts x WHERE x.pay_key = b.g1 || '|' || b.g2 OR x.event_id = b.id) a ON true$a$,
$b$        -- DBL-0344: held amounts are on no file; in a split the payment's own file comes first
        SELECT (array_agg(x.id ORDER BY x.o))[1] AS id, (array_agg(x.action ORDER BY x.o))[1] AS action, (array_agg(x.created_by ORDER BY x.o))[1] AS created_by,
               (array_agg(x.repair_card_id ORDER BY x.o))[1] AS repair_card_id,
               coalesce(sum(x.main_amount + x.gst_amount) FILTER (WHERE x.action <> 'held'), 0) AS got,
               coalesce(sum(x.main_amount) FILTER (WHERE x.action = 'held'), 0) AS held
          FROM (SELECT y.*, row_number() OVER (ORDER BY y.split_role IS NOT DISTINCT FROM 'part', y.action = 'held', y.id DESC) AS o
                  FROM acts y WHERE y.pay_key = b.g1 || '|' || b.g2 OR y.event_id = b.id) x) a ON true$b$);
  d := pg_temp.patch(d, $a$CASE WHEN j.action = 'on_file' OR j.got >=$a$, $b$CASE WHEN j.held > 0 THEN 'held'
              WHEN j.action = 'on_file' OR j.got >=$b$);
  EXECUTE d;

  -- Clear matches and the 6 am posting leave a payment with a held amount alone.
  d := pg_get_functiondef('public._payment_inbox_clear_matches(boolean)'::regprocedure);
  d := pg_temp.patch(d, $a$WHERE r.state <> 'posted' AND r.posted_amount = 0$a$, $b$WHERE r.state NOT IN ('posted', 'held') AND r.posted_amount = 0$b$);
  EXECUTE d;

  -- Posting: the rest of a payment that shows as posted because its file is fully paid can still be posted, with a reason.
  d := pg_get_functiondef('public.payment_inbox_post_disbursement(bigint, integer, numeric, numeric, numeric, date, text, text, numeric)'::regprocedure);
  d := pg_temp.patch(d, $a$  IF d.state = 'posted' THEN RAISE EXCEPTION 'This payment is already on the file. Refresh the list.' USING ERRCODE = '23514'; END IF;$a$,
$b$  IF d.state = 'held' THEN RAISE EXCEPTION 'A part of this payment is on hold. Post the held amount or undo it first.' USING ERRCODE = '23514'; END IF;
  IF d.state = 'posted' AND NOT (v_reason IS NOT NULL AND public._payment_inbox_rest(d.event_id, d.pay_key, d.card_id, d.state, d.action, d.net_amount, d.gst_amount, d.posted_amount) > 0) THEN
    RAISE EXCEPTION 'This payment is already on the file. Refresh the list.' USING ERRCODE = '23514';
  END IF;
  IF d.state = 'posted' AND v_main + v_gst > public._payment_inbox_rest(d.event_id, d.pay_key, d.card_id, d.state, d.action, d.net_amount, d.gst_amount, d.posted_amount) + 1 THEN
    RAISE EXCEPTION 'The amount is more than what is left of this payment' USING ERRCODE = '23514';
  END IF;$b$);
  EXECUTE d;

  d := pg_get_functiondef('public.payment_inbox_disbursement_on_file(bigint, text)'::regprocedure);
  d := pg_temp.patch(d, $a$  IF d.state = 'posted' THEN$a$, $b$  IF d.state = 'held' THEN RAISE EXCEPTION 'A part of this payment is on hold. Post the held amount or undo it first.' USING ERRCODE = '23514'; END IF;
  IF d.state = 'posted' THEN$b$);
  EXECUTE d;

  -- Undo takes back the whole split.
  d := pg_get_functiondef('public.payment_inbox_undo_disbursement(bigint, text)'::regprocedure);
  d := pg_temp.patch(d, $a$RAISE EXCEPTION 'Already undone' USING ERRCODE = '23514'; END IF;$a$, $b$RAISE EXCEPTION 'Already undone' USING ERRCODE = '23514'; END IF;
  IF a.split_group IS NOT NULL AND current_setting('payment_inbox.undo_row', true) IS DISTINCT FROM 'on' THEN
    PERFORM public._payment_inbox_undo_split(a.split_group, p_reason);
    RETURN;
  END IF;$b$);
  EXECUTE d;

  d := pg_get_functiondef('public.payment_inbox_list_disbursements(text, text, integer, integer, boolean)'::regprocedure);
  d := pg_temp.patch(d, $a$d.action_id, d.action, d.action_by,
           c.job_card_no$a$, $b$d.action_id, d.action, d.action_by, d.pay_key,
           c.job_card_no$b$);
  d := pg_temp.patch(d, $a$- 'reg_number' - 'card_id')$a$, $b$- 'reg_number' - 'card_id' - 'pay_key')
        || public._payment_inbox_split_json(event_id, pay_key) || jsonb_build_object('rest_amount', public._payment_inbox_rest(event_id, pay_key, card_id, state, action, net_amount, gst_amount, posted_amount))$b$);
  d := pg_temp.patch(d, $a$    'can_modify', public.accounts_can_modify(),$a$, $b$    'can_modify', public.accounts_can_modify(),
    'split', (SELECT jsonb_build_object('admin_above', g.admin_above, 'is_admin', public.is_admin()) FROM public.payment_inbox_split_settings g),$b$);
  EXECUTE d;

  d := pg_get_functiondef('public.payment_inbox_file_detail(integer)'::regprocedure);
  d := pg_temp.patch(d, $a$'reference', y.reference) ORDER BY$a$,
    $b$'reference', y.reference, 'note', CASE WHEN y.remarks LIKE 'Payment Inbox · Part of %' THEN substr(y.remarks, 17) END) ORDER BY$b$);
  EXECUTE d;

  -- The old recon posting leaves files of a split alone, also when its switch is on again.
  d := pg_get_functiondef('public.sync_bodyshop_insurance_recon_for_card(integer,boolean,boolean)'::regprocedure);
  d := pg_temp.patch(d, $a$  IF public.insurance_recon_production_automation_suspended() AND NOT coalesce(p_dry_run, false) THEN$a$, $b$  -- DBL-0344: nor ever on a file with a part of a split payment: the mail's figures would put the split back.
  IF (public.insurance_recon_production_automation_suspended()
      OR EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions a WHERE a.repair_card_id = p_repair_card_id AND a.split_group IS NOT NULL AND a.undone_at IS NULL))
     AND NOT coalesce(p_dry_run, false) THEN$b$);
  EXECUTE d;
END $mig$;

-- ── New ─────────────────────────────────────────────────────────────────────
-- What is left of a payment that shows as posted because its file is fully paid.
-- Often only a missing part was posted from the inbox and the desk had typed the rest before: all money on the file counts, whoever
-- entered it, but not the lines that were posted here for another payment.
CREATE FUNCTION public._payment_inbox_rest(p_event_id bigint, p_pay_key text, p_card integer, p_state text, p_action text, p_net numeric, p_gst numeric, p_posted numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_pay numeric := coalesce(p_net, p_gst, 0); v_file numeric; v_else numeric; v numeric;
BEGIN
  IF p_state IS DISTINCT FROM 'posted' OR p_action IS DISTINCT FROM 'posted' OR p_card IS NULL OR coalesce(p_posted, 0) <= 0 OR v_pay - p_posted <= 1 THEN RETURN 0; END IF;
  SELECT coalesce(sum(l.amount), 0) INTO v_file FROM public.bodyshop_settlement_lines l
   WHERE l.repair_card_id = p_card AND l.party = 'insurance' AND l.line_type = 'do_component' AND l.component IN ('MAIN', 'GST') AND NOT l.is_reversed
     AND NOT EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions o  -- lines of another payment, such as its GST sent later
                      WHERE o.repair_card_id = p_card AND o.undone_at IS NULL AND o.event_id <> p_event_id AND o.pay_key <> p_pay_key AND l.id = ANY (o.line_ids));
  SELECT coalesce(sum(a.main_amount + a.gst_amount), 0) INTO v_else FROM public.payment_inbox_disbursement_actions a
   WHERE a.undone_at IS NULL AND a.action = 'posted' AND a.repair_card_id <> p_card AND (a.event_id = p_event_id OR a.pay_key = p_pay_key);
  v := round(least(v_pay - p_posted, v_pay - v_else - v_file), 2);
  RETURN CASE WHEN v > 1 THEN v ELSE 0 END;
END $function$;

CREATE FUNCTION public._payment_inbox_split_json(p_event_id bigint, p_pay_key text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'held_amount', coalesce(sum(a.main_amount) FILTER (WHERE a.action = 'held'), 0),
    'held_action_id', max(a.id) FILTER (WHERE a.action = 'held'),
    'held_note', (array_agg(a.note ORDER BY a.id DESC) FILTER (WHERE a.action = 'held'))[1],
    'parts', coalesce(jsonb_agg(jsonb_build_object('card_id', c.id, 'reg_number', c.reg_number, 'job_card_no', c.job_card_no, 'amount', a.main_amount + a.gst_amount, 'note', a.note)
                      ORDER BY a.id) FILTER (WHERE a.split_role = 'part'), '[]'::jsonb))
    FROM public.payment_inbox_disbursement_actions a LEFT JOIN public.bodyshop_repair_cards c ON c.id = a.repair_card_id
   WHERE a.undone_at IS NULL AND a.split_group IS NOT NULL AND (a.event_id = p_event_id OR a.pay_key = p_pay_key)
$function$;

-- One amount of a payment on a file that is not the payment's own (or a held amount on any file). Checks the file, writes a MAIN line, notes it.
CREATE FUNCTION public._payment_inbox_post_part(p_event_id bigint, p_pay_key text, p_insurer text, p_group uuid, p_main_card integer, p_card integer,
  p_amount numeric, p_date date, p_ref text, p_reason text, p_confirm boolean)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE
  c record; m record; v_name text; v_utr text := upper(regexp_replace(coalesce(p_ref, ''), '[^0-9A-Za-z]', '', 'g')); v_mine bigint[]; v_moved numeric; v_limit numeric;
  v_max bigint; v_ids bigint[]; v_actor text; v_id bigint;
BEGIN
  SELECT r.id, coalesce(r.reg_number, r.job_card_no) AS name, r.insurance_company, s.invoice_account, s.do_amount, coalesce(s.insurance_due_amount, 0) AS due INTO c
    FROM public.bodyshop_repair_cards r LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = r.id
   WHERE r.id = p_card AND coalesce(r.overall_status, '') <> 'cancelled';
  IF NOT FOUND THEN RAISE EXCEPTION 'Repair file not found' USING ERRCODE = 'P0002'; END IF;
  v_name := c.name;
  IF coalesce(c.do_amount, 0) <= 0 THEN RAISE EXCEPTION '% has no DO amount. Add its DO first.', v_name USING ERRCODE = '23514'; END IF;

  SELECT array_agg(x) INTO v_mine FROM public.payment_inbox_disbursement_actions a CROSS JOIN LATERAL unnest(a.line_ids) x
   WHERE a.undone_at IS NULL AND (a.event_id = p_event_id OR a.pay_key = p_pay_key);
  IF length(v_utr) >= 6 AND EXISTS (
       SELECT 1 FROM public.bodyshop_settlement_lines l
        WHERE l.repair_card_id = p_card AND l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed AND NOT l.id = ANY (coalesce(v_mine, '{}'))
          AND position(v_utr in upper(regexp_replace(coalesce(l.reference, ''), '[^0-9A-Za-z]', '', 'g'))) > 0) THEN
    RAISE EXCEPTION 'This UTR is already on %. Check that entry first.', v_name USING ERRCODE = '23514';
  END IF;

  IF p_card IS DISTINCT FROM p_main_card AND NOT public.is_admin() THEN
    IF NOT coalesce(public.insurance_recon_insurer_identity_compatible(p_insurer, c.insurance_company, c.invoice_account), false) THEN
      RAISE EXCEPTION '% is with another insurer (%). Only an admin can post this part there.', v_name, coalesce(c.insurance_company, 'not set') USING ERRCODE = '42501';
    END IF;
    SELECT g.admin_above INTO v_limit FROM public.payment_inbox_split_settings g;
    SELECT coalesce(sum(a.main_amount + a.gst_amount), 0) INTO v_moved FROM public.payment_inbox_disbursement_actions a
     WHERE a.undone_at IS NULL AND a.split_role = 'part' AND a.repair_card_id IS DISTINCT FROM p_main_card AND (a.event_id = p_event_id OR a.pay_key = p_pay_key);
    IF v_moved + p_amount > v_limit THEN
      RAISE EXCEPTION 'More than ₹% of one payment on other files needs an admin.', v_limit USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NOT coalesce(p_confirm, false) THEN
    IF p_amount > c.due + 1 THEN RAISE EXCEPTION 'The insurer owes only ₹% on %. Tick to post it anyway.', c.due, v_name USING ERRCODE = '23514'; END IF;
    IF EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = p_card AND l.party = 'insurance' AND l.line_type = 'do_component'
                  AND NOT l.is_reversed AND abs(l.amount - p_amount) <= 1) THEN
      RAISE EXCEPTION '₹% is already on %. Tick to post it anyway.', p_amount, v_name USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT coalesce(r.reg_number, r.job_card_no) AS name, r.job_card_no INTO m FROM public.bodyshop_repair_cards r WHERE r.id = p_main_card;
  SELECT coalesce(max(l.id), 0) INTO v_max FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = p_card;
  PERFORM public.add_bodyshop_settlement_line(p_repair_card_id := p_card, p_txn_date := p_date, p_reference := p_ref,
    p_remarks := concat_ws(' · ', 'Payment Inbox', format('Part of the payment for %s', coalesce(m.name || ' (' || m.job_card_no || ')', 'another car')), p_reason), p_main_amount := p_amount);
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  SELECT array_agg(l.id ORDER BY l.id) INTO v_ids FROM public.bodyshop_settlement_lines l
   WHERE l.repair_card_id = p_card AND l.id > v_max AND l.party = 'insurance' AND l.line_type = 'do_component' AND l.actor_email IS NOT DISTINCT FROM v_actor AND l.import_row_token IS NULL;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'The payment was not saved. Try again.'; END IF;
  INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, line_ids, main_amount, note, created_by, split_group, split_role, pay_date, pay_ref)
  VALUES (p_pay_key, p_event_id, 'posted', p_card, v_ids, p_amount, p_reason, v_actor, p_group, 'part', p_date, p_ref) RETURNING id INTO v_id;
  RETURN v_id;
END $function$;

-- p_main, p_gst, p_tds: the payment's own file. p_parts: [{"card_id": 1, "amount": 303}], money received, no TDS. p_hold: not known yet where it belongs.
-- All of these together must be what is left of the payment. p_write_off: a reason to write off what the insurer still owes on the own file.
CREATE FUNCTION public.payment_inbox_post_split(p_event_id bigint, p_repair_card_id integer, p_main numeric, p_gst numeric, p_tds numeric, p_date date, p_reference text,
  p_reason text DEFAULT NULL, p_do_amount numeric DEFAULT NULL, p_parts jsonb DEFAULT '[]'::jsonb, p_hold numeric DEFAULT 0, p_write_off text DEFAULT NULL, p_confirm boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE
  d record; p record; v_group uuid := gen_random_uuid(); v_actor text; v_id bigint; v_max bigint; v_cards integer[]; v_n integer; v_line bigint;
  v_reason text := nullif(btrim(p_reason), ''); v_ref text := nullif(btrim(p_reference), ''); v_off text := nullif(btrim(p_write_off), '');
  v_own numeric := round(greatest(coalesce(p_main, 0), 0), 2) + round(greatest(coalesce(p_gst, 0), 0), 2); v_hold numeric := round(greatest(coalesce(p_hold, 0), 0), 2);
  v_moved numeric; v_left numeric; v_note text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  IF jsonb_typeof(coalesce(p_parts, '[]'::jsonb)) <> 'array' THEN RAISE EXCEPTION 'Check the other files' USING ERRCODE = '23514'; END IF;
  SELECT array_agg(x.card_id ORDER BY x.card_id), count(*), coalesce(sum(round(x.amount, 2)), 0) INTO v_cards, v_n, v_moved
    FROM jsonb_to_recordset(coalesce(p_parts, '[]'::jsonb)) AS x(card_id integer, amount numeric);
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(coalesce(p_parts, '[]'::jsonb)) AS x(card_id integer, amount numeric) WHERE x.card_id IS NULL OR coalesce(x.amount, 0) < 0.01) THEN
    RAISE EXCEPTION 'Choose a file and an amount for each part' USING ERRCODE = '23514';
  END IF;
  IF p_repair_card_id = ANY (v_cards) THEN RAISE EXCEPTION 'That is the payment''s own file. Choose “This file” for it.' USING ERRCODE = '23514'; END IF;
  IF v_n > (SELECT count(DISTINCT x) FROM unnest(v_cards) x) THEN RAISE EXCEPTION 'The same file is chosen twice' USING ERRCODE = '23514'; END IF;
  IF v_n > 10 THEN RAISE EXCEPTION 'At most 10 other files' USING ERRCODE = '23514'; END IF;
  IF v_n = 0 AND v_hold = 0 AND v_off IS NULL THEN RAISE EXCEPTION 'Nothing to split' USING ERRCODE = '23514'; END IF;
  IF (v_n > 0 OR v_hold > 0) AND v_reason IS NULL THEN RAISE EXCEPTION 'Write a reason' USING ERRCODE = '23514'; END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN RAISE EXCEPTION 'Check the payment date' USING ERRCODE = '23514'; END IF;

  -- The locks of the automatic reconciliation, always in the same order.
  FOR p IN SELECT DISTINCT x AS id FROM unnest(array_append(v_cards, p_repair_card_id)) x ORDER BY 1 LOOP PERFORM pg_advisory_xact_lock(883421, p.id); END LOOP;
  PERFORM pg_advisory_xact_lock(883422, hashint8(p_event_id));
  SELECT * INTO d FROM public._payment_inbox_disbursement_rows() r WHERE r.event_id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found. Refresh the list.' USING ERRCODE = 'P0002'; END IF;
  IF d.state = 'held' THEN RAISE EXCEPTION 'A part of this payment is on hold. Post the held amount or undo it first.' USING ERRCODE = '23514'; END IF;
  IF d.state = 'posted' AND public._payment_inbox_rest(d.event_id, d.pay_key, d.card_id, d.state, d.action, d.net_amount, d.gst_amount, d.posted_amount) = 0 THEN
    RAISE EXCEPTION 'This payment is already on the file. Refresh the list.' USING ERRCODE = '23514';
  END IF;
  v_left := CASE WHEN d.state = 'posted' THEN public._payment_inbox_rest(d.event_id, d.pay_key, d.card_id, d.state, d.action, d.net_amount, d.gst_amount, d.posted_amount)
                 ELSE coalesce(d.net_amount, d.gst_amount, 0) - d.posted_amount END;
  IF v_n + v_hold > 0 AND abs(v_own + v_moved + v_hold - v_left) > 1 THEN
    RAISE EXCEPTION 'The parts make ₹%, but ₹% of this payment is left', v_own + v_moved + v_hold, v_left USING ERRCODE = '23514';
  END IF;
  IF v_own = 0 AND coalesce(p_tds, 0) > 0 THEN RAISE EXCEPTION 'TDS can only be posted together with money on this file' USING ERRCODE = '23514'; END IF;
  IF v_own = 0 AND v_n = 0 AND d.posted_amount = 0 THEN RAISE EXCEPTION 'Post at least a part of the payment. Until then it stays in the list.' USING ERRCODE = '23514'; END IF;
  IF v_off IS NOT NULL AND (v_own = 0 OR v_n > 0 OR v_hold > 0) THEN RAISE EXCEPTION 'Write off only when the whole payment is on this file' USING ERRCODE = '23514'; END IF;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;

  IF v_own > 0 THEN
    -- Without p_confirm a doubt about the own file (same UTR, more than is due) is refused there, whatever the reason for the split says.
    v_id := (public.payment_inbox_post_disbursement(p_event_id, p_repair_card_id, p_main, p_gst, p_tds, p_date, p_reference,
               CASE WHEN p_confirm OR d.state = 'posted' THEN coalesce(v_reason, v_off) END, p_do_amount)->>'action_id')::bigint;
    UPDATE public.payment_inbox_disbursement_actions SET split_group = v_group, split_role = 'main', pay_date = p_date, pay_ref = v_ref WHERE id = v_id;
  END IF;

  FOR p IN SELECT x.card_id, round(x.amount, 2) AS amount FROM jsonb_to_recordset(coalesce(p_parts, '[]'::jsonb)) AS x(card_id integer, amount numeric) LOOP
    PERFORM public._payment_inbox_post_part(p_event_id, d.pay_key, d.insurer, v_group, p_repair_card_id, p.card_id, p.amount, p_date, v_ref, v_reason, p_confirm);
  END LOOP;
  IF v_hold > 0 THEN
    INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, line_ids, main_amount, note, created_by, split_group, split_role, pay_date, pay_ref)
    VALUES (d.pay_key, d.event_id, 'held', p_repair_card_id, '{}', v_hold, v_reason, v_actor, v_group, 'held', p_date, v_ref);
  END IF;

  IF v_off IS NOT NULL THEN
    SELECT coalesce(max(l.id), 0) INTO v_max FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = p_repair_card_id;
    PERFORM public.write_off_bodyshop_do_residual(p_repair_card_id, 'Payment Inbox · ' || v_off);
    SELECT l.id INTO v_line FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = p_repair_card_id AND l.id > v_max AND l.line_type = 'waiver' ORDER BY l.id DESC LIMIT 1;
    IF v_line IS NULL THEN RAISE EXCEPTION 'The write-off was not saved. Try again.'; END IF;
    UPDATE public.payment_inbox_disbursement_actions SET line_ids = line_ids || v_line WHERE id = v_id;
  END IF;

  -- The own file's note says where the rest went.
  SELECT concat_ws(' · ', v_reason, CASE WHEN v_off IS NOT NULL THEN 'Rest written off: ' || v_off END,
           (SELECT string_agg(format('₹%s on %s', x.amount, coalesce(c.reg_number, c.job_card_no)), ', ')
              FROM jsonb_to_recordset(coalesce(p_parts, '[]'::jsonb)) AS x(card_id integer, amount numeric) JOIN public.bodyshop_repair_cards c ON c.id = x.card_id),
           CASE WHEN v_hold > 0 THEN format('₹%s on hold', v_hold) END) INTO v_note;
  UPDATE public.payment_inbox_disbursement_actions SET note = v_note WHERE id = v_id;
  RETURN jsonb_build_object('split_group', v_group, 'action_id', v_id);
END $function$;

-- Puts a held amount, or a part of it, on a file. The rest stays on hold.
CREATE FUNCTION public.payment_inbox_post_held(p_action_id bigint, p_repair_card_id integer, p_amount numeric, p_reason text, p_confirm boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE a public.payment_inbox_disbursement_actions%ROWTYPE; v_amount numeric := round(coalesce(p_amount, 0), 2); v_reason text := nullif(btrim(p_reason), ''); v_insurer text; v_actor text; v_id bigint;
BEGIN
  PERFORM public._payment_inbox_require(true);
  SELECT * INTO a FROM public.payment_inbox_disbursement_actions WHERE id = p_action_id FOR UPDATE;
  IF NOT FOUND OR a.action <> 'held' OR a.undone_at IS NOT NULL THEN RAISE EXCEPTION 'This amount is no longer on hold. Refresh the list.' USING ERRCODE = '23514'; END IF;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'Write a reason' USING ERRCODE = '23514'; END IF;
  IF v_amount <= 0 OR v_amount > a.main_amount THEN RAISE EXCEPTION 'Enter an amount up to ₹%', a.main_amount USING ERRCODE = '23514'; END IF;
  PERFORM pg_advisory_xact_lock(883421, p_repair_card_id);
  PERFORM pg_advisory_xact_lock(883422, hashint8(a.event_id));
  SELECT coalesce((SELECT e.insurer FROM public.insurance_recon_events e WHERE e.id = a.event_id),
                  (SELECT f.insurer FROM public.payment_inbox_attachment_payments f WHERE f.id = -a.event_id)) INTO v_insurer;  -- below 0: read from an attached file
  v_id := public._payment_inbox_post_part(a.event_id, a.pay_key, v_insurer, a.split_group, a.repair_card_id, p_repair_card_id, v_amount, a.pay_date, a.pay_ref, v_reason, p_confirm);
  SELECT x.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() x;
  UPDATE public.payment_inbox_disbursement_actions SET undone_at = now(), undone_by = v_actor, undo_reason = 'Held amount posted' WHERE id = a.id;
  IF a.main_amount - v_amount >= 0.01 THEN
    INSERT INTO public.payment_inbox_disbursement_actions (pay_key, event_id, action, repair_card_id, line_ids, main_amount, note, created_by, split_group, split_role, pay_date, pay_ref)
    VALUES (a.pay_key, a.event_id, 'held', a.repair_card_id, '{}', a.main_amount - v_amount, a.note, a.created_by, a.split_group, 'held', a.pay_date, a.pay_ref);
  END IF;
  RETURN jsonb_build_object('action_id', v_id);
END $function$;

CREATE FUNCTION public._payment_inbox_undo_split(p_group uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE v_id bigint; v_ids bigint[]; v_card integer; v_cards integer[];
BEGIN
  SELECT array_agg(a.id ORDER BY a.id DESC), array_agg(DISTINCT a.repair_card_id) INTO v_ids, v_cards
    FROM public.payment_inbox_disbursement_actions a WHERE a.split_group = p_group AND a.undone_at IS NULL;
  FOR v_card IN SELECT x FROM unnest(v_cards) x WHERE x IS NOT NULL ORDER BY 1 LOOP PERFORM pg_advisory_xact_lock(883421, v_card); END LOOP;
  PERFORM set_config('payment_inbox.undo_row', 'on', true);
  FOREACH v_id IN ARRAY v_ids LOOP PERFORM public.payment_inbox_undo_disbursement(v_id, p_reason); END LOOP;
  PERFORM set_config('payment_inbox.undo_row', 'off', true);
END $function$;

-- Every split of a period, one row for each file or held amount, so that Accounts can enter the same division in Busy.
CREATE FUNCTION public.payment_inbox_list_splits(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT coalesce(jsonb_agg(jsonb_build_object('split', dense_rank, 'done_on', (created_at AT TIME ZONE 'Asia/Kolkata')::date, 'paid_on', pay_date, 'utr', pay_ref, 'insurer', insurer,
           'role', split_role, 'reg_number', CASE WHEN split_role <> 'held' THEN reg_number END, 'job_card_no', CASE WHEN split_role <> 'held' THEN job_card_no END,
           'main', main_amount, 'gst', gst_amount, 'tds', tds_amount, 'note', note, 'by', created_by) ORDER BY dense_rank, ord, id), '[]'::jsonb) INTO v
    FROM (SELECT a.*, coalesce(e.insurer, f.insurer) AS insurer, c.reg_number, c.job_card_no, array_position(ARRAY['main', 'part', 'held'], a.split_role) AS ord,
                 dense_rank() OVER (ORDER BY g.first_at, a.split_group)
            FROM public.payment_inbox_disbursement_actions a
            JOIN (SELECT x.split_group, min(x.created_at) AS first_at FROM public.payment_inbox_disbursement_actions x WHERE x.split_group IS NOT NULL GROUP BY 1) g ON g.split_group = a.split_group
            LEFT JOIN public.insurance_recon_events e ON e.id = a.event_id LEFT JOIN public.payment_inbox_attachment_payments f ON f.id = -a.event_id
            LEFT JOIN public.bodyshop_repair_cards c ON c.id = a.repair_card_id
           WHERE a.undone_at IS NULL AND (g.first_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to) z;
  RETURN v;
END $function$;

CREATE FUNCTION public.payment_inbox_set_split_limit(p_amount numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
BEGIN
  PERFORM public._payment_inbox_require(true);
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only an admin can change this limit' USING ERRCODE = '42501'; END IF;
  IF p_amount IS NULL OR p_amount < 0 THEN RAISE EXCEPTION 'Enter an amount of 0 or more' USING ERRCODE = '23514'; END IF;
  UPDATE public.payment_inbox_split_settings SET admin_above = round(p_amount, 2), updated_at = now(), updated_by = (SELECT a.actor_email FROM public._bodyshop_settlement_actor() a);
  RETURN round(p_amount, 2);
END $function$;

REVOKE ALL ON FUNCTION public._payment_inbox_rest(bigint, text, integer, text, text, numeric, numeric, numeric), public._payment_inbox_split_json(bigint, text),
  public._payment_inbox_post_part(bigint, text, text, uuid, integer, integer, numeric, date, text, text, boolean), public._payment_inbox_undo_split(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.payment_inbox_post_split(bigint, integer, numeric, numeric, numeric, date, text, text, numeric, jsonb, numeric, text, boolean),
  public.payment_inbox_post_held(bigint, integer, numeric, text, boolean), public.payment_inbox_list_splits(date, date), public.payment_inbox_set_split_limit(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._payment_inbox_rest(bigint, text, integer, text, text, numeric, numeric, numeric), public._payment_inbox_split_json(bigint, text),
  public._payment_inbox_post_part(bigint, text, text, uuid, integer, integer, numeric, date, text, text, boolean), public._payment_inbox_undo_split(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.payment_inbox_post_split(bigint, integer, numeric, numeric, numeric, date, text, text, numeric, jsonb, numeric, text, boolean),
  public.payment_inbox_post_held(bigint, integer, numeric, text, boolean), public.payment_inbox_list_splits(date, date), public.payment_inbox_set_split_limit(numeric) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
