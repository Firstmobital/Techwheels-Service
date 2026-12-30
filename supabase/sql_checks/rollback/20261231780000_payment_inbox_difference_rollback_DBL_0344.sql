-- Rollback of DBL-0344. Take the screen part back first.
-- Stops while a split payment stands: undo those in the Payment Inbox first, or their other files could no longer be undone together.
BEGIN;
DO $chk$
BEGIN
  IF EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions WHERE split_group IS NOT NULL AND undone_at IS NULL) THEN
    RAISE EXCEPTION 'There are split payments. Undo them in the Payment Inbox first.';
  END IF;
END $chk$;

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
  d := pg_temp.patch(d, $a$(a.action IN ('on_file', 'held') OR EXISTS$a$,
    $b$(a.action = 'on_file' OR EXISTS$b$);
  d := pg_temp.patch(d, $a$a.created_by AS action_by, a.got, a.held,$a$,
    $b$a.created_by AS action_by, a.got,$b$);
  d := pg_temp.patch(d, $a$        -- DBL-0344: held amounts are on no file; in a split the payment's own file comes first
        SELECT (array_agg(x.id ORDER BY x.o))[1] AS id, (array_agg(x.action ORDER BY x.o))[1] AS action, (array_agg(x.created_by ORDER BY x.o))[1] AS created_by,
               (array_agg(x.repair_card_id ORDER BY x.o))[1] AS repair_card_id,
               coalesce(sum(x.main_amount + x.gst_amount) FILTER (WHERE x.action <> 'held'), 0) AS got,
               coalesce(sum(x.main_amount) FILTER (WHERE x.action = 'held'), 0) AS held
          FROM (SELECT y.*, row_number() OVER (ORDER BY y.split_role IS NOT DISTINCT FROM 'part', y.action = 'held', y.id DESC) AS o
                  FROM acts y WHERE y.pay_key = b.g1 || '|' || b.g2 OR y.event_id = b.id) x) a ON true$a$,
    $b$        SELECT max(x.id) AS id, (array_agg(x.action ORDER BY x.id DESC))[1] AS action, (array_agg(x.created_by ORDER BY x.id DESC))[1] AS created_by,
               (array_agg(x.repair_card_id ORDER BY x.id DESC))[1] AS repair_card_id, coalesce(sum(x.main_amount + x.gst_amount), 0) AS got
          FROM acts x WHERE x.pay_key = b.g1 || '|' || b.g2 OR x.event_id = b.id) a ON true$b$);
  d := pg_temp.patch(d, $a$CASE WHEN j.held > 0 THEN 'held'
              WHEN j.action = 'on_file' OR j.got >=$a$,
    $b$CASE WHEN j.action = 'on_file' OR j.got >=$b$);
  EXECUTE d;

  -- Clear matches and the 6 am posting leave a payment with a held amount alone.
  d := pg_get_functiondef('public._payment_inbox_clear_matches(boolean)'::regprocedure);
  d := pg_temp.patch(d, $a$WHERE r.state NOT IN ('posted', 'held') AND r.posted_amount = 0$a$,
    $b$WHERE r.state <> 'posted' AND r.posted_amount = 0$b$);
  EXECUTE d;

  -- Posting: the rest of a payment that shows as posted because its file is fully paid can still be posted, with a reason.
  d := pg_get_functiondef('public.payment_inbox_post_disbursement(bigint, integer, numeric, numeric, numeric, date, text, text, numeric)'::regprocedure);
  d := pg_temp.patch(d, $a$  IF d.state = 'held' THEN RAISE EXCEPTION 'A part of this payment is on hold. Post the held amount or undo it first.' USING ERRCODE = '23514'; END IF;
  IF d.state = 'posted' AND NOT (v_reason IS NOT NULL AND public._payment_inbox_rest(d.event_id, d.pay_key, d.card_id, d.state, d.action, d.net_amount, d.gst_amount, d.posted_amount) > 0) THEN
    RAISE EXCEPTION 'This payment is already on the file. Refresh the list.' USING ERRCODE = '23514';
  END IF;
  IF d.state = 'posted' AND v_main + v_gst > public._payment_inbox_rest(d.event_id, d.pay_key, d.card_id, d.state, d.action, d.net_amount, d.gst_amount, d.posted_amount) + 1 THEN
    RAISE EXCEPTION 'The amount is more than what is left of this payment' USING ERRCODE = '23514';
  END IF;$a$,
    $b$  IF d.state = 'posted' THEN RAISE EXCEPTION 'This payment is already on the file. Refresh the list.' USING ERRCODE = '23514'; END IF;$b$);
  EXECUTE d;

  d := pg_get_functiondef('public.payment_inbox_disbursement_on_file(bigint, text)'::regprocedure);
  d := pg_temp.patch(d, $a$  IF d.state = 'held' THEN RAISE EXCEPTION 'A part of this payment is on hold. Post the held amount or undo it first.' USING ERRCODE = '23514'; END IF;
  IF d.state = 'posted' THEN$a$,
    $b$  IF d.state = 'posted' THEN$b$);
  EXECUTE d;

  -- Undo takes back the whole split.
  d := pg_get_functiondef('public.payment_inbox_undo_disbursement(bigint, text)'::regprocedure);
  d := pg_temp.patch(d, $a$RAISE EXCEPTION 'Already undone' USING ERRCODE = '23514'; END IF;
  IF a.split_group IS NOT NULL AND current_setting('payment_inbox.undo_row', true) IS DISTINCT FROM 'on' THEN
    PERFORM public._payment_inbox_undo_split(a.split_group, p_reason);
    RETURN;
  END IF;$a$,
    $b$RAISE EXCEPTION 'Already undone' USING ERRCODE = '23514'; END IF;$b$);
  EXECUTE d;

  d := pg_get_functiondef('public.payment_inbox_list_disbursements(text, text, integer, integer, boolean)'::regprocedure);
  d := pg_temp.patch(d, $a$d.action_id, d.action, d.action_by, d.pay_key,
           c.job_card_no$a$,
    $b$d.action_id, d.action, d.action_by,
           c.job_card_no$b$);
  d := pg_temp.patch(d, $a$- 'reg_number' - 'card_id' - 'pay_key')
        || public._payment_inbox_split_json(event_id, pay_key) || jsonb_build_object('rest_amount', public._payment_inbox_rest(event_id, pay_key, card_id, state, action, net_amount, gst_amount, posted_amount))$a$,
    $b$- 'reg_number' - 'card_id')$b$);
  d := pg_temp.patch(d, $a$    'can_modify', public.accounts_can_modify(),
    'split', (SELECT jsonb_build_object('admin_above', g.admin_above, 'is_admin', public.is_admin()) FROM public.payment_inbox_split_settings g),$a$,
    $b$    'can_modify', public.accounts_can_modify(),$b$);
  EXECUTE d;

  d := pg_get_functiondef('public.payment_inbox_file_detail(integer)'::regprocedure);
  d := pg_temp.patch(d, $a$'reference', y.reference, 'note', CASE WHEN y.remarks LIKE 'Payment Inbox · Part of %' THEN substr(y.remarks, 17) END) ORDER BY$a$,
    $b$'reference', y.reference) ORDER BY$b$);
  EXECUTE d;

  d := pg_get_functiondef('public.sync_bodyshop_insurance_recon_for_card(integer,boolean,boolean)'::regprocedure);
  d := pg_temp.patch(d, $a$  -- DBL-0344: nor ever on a file with a part of a split payment: the mail's figures would put the split back.
  IF (public.insurance_recon_production_automation_suspended()
      OR EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions a WHERE a.repair_card_id = p_repair_card_id AND a.split_group IS NOT NULL AND a.undone_at IS NULL))
     AND NOT coalesce(p_dry_run, false) THEN$a$, $b$  IF public.insurance_recon_production_automation_suspended() AND NOT coalesce(p_dry_run, false) THEN$b$);
  EXECUTE d;
END $mig$;

DROP FUNCTION public.payment_inbox_set_split_limit(numeric);
DROP FUNCTION public.payment_inbox_list_splits(date, date);
DROP FUNCTION public.payment_inbox_post_held(bigint, integer, numeric, text, boolean);
DROP FUNCTION public.payment_inbox_post_split(bigint, integer, numeric, numeric, numeric, date, text, text, numeric, jsonb, numeric, text, boolean);
DROP FUNCTION public._payment_inbox_undo_split(uuid, text);
DROP FUNCTION public._payment_inbox_post_part(bigint, text, text, uuid, integer, integer, numeric, date, text, text, boolean);
DROP FUNCTION public._payment_inbox_split_json(bigint, text);
DROP FUNCTION public._payment_inbox_rest(bigint, text, integer, text, text, numeric, numeric, numeric);
DROP TABLE public.payment_inbox_split_settings;
-- The columns stay: they hold the history of splits that were undone. The old functions do not use them.
ALTER TABLE public.payment_inbox_disbursement_actions DROP CONSTRAINT payment_inbox_disbursement_actions_action_check;
ALTER TABLE public.payment_inbox_disbursement_actions ADD CONSTRAINT payment_inbox_disbursement_actions_action_check CHECK (action IN ('posted', 'on_file')) NOT VALID;
NOTIFY pgrst, 'reload schema';
COMMIT;
