-- DBL-0343. The DO mail of a Bodyshop file, so Accounts can open the insurer's mail and PDF next to the DO amount.
-- Finds the mail from the saved DO list (DBL-0301), so it adds no heavy query. The mail and its PDF are opened with the existing
-- payment_inbox_mail() and the payment-inbox-mail edge function.
-- A file whose DO mail was not found can be given one by hand. That never changes the DO amount or any money.
-- Needs DBL-0301 (_payment_inbox_cached, live since 2026-12-25) and DBL-0345 (_payment_inbox_tds_num).
-- Rollback: supabase/sql_checks/rollback/20261231760000_payment_inbox_file_do_mail_rollback_DBL_0343.sql
BEGIN;
DO $chk$
BEGIN
  IF to_regprocedure('public._payment_inbox_cached(text,text,text,boolean)') IS NULL OR to_regprocedure('public._payment_inbox_tds_num(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Apply DBL-0301 and DBL-0345 first';
  END IF;
END $chk$;

CREATE TABLE public.payment_inbox_do_mail_links (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id),
  event_id bigint NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_by text,
  removed_at timestamptz
);
CREATE UNIQUE INDEX payment_inbox_do_mail_links_live_uq ON public.payment_inbox_do_mail_links (repair_card_id) WHERE removed_at IS NULL;
ALTER TABLE public.payment_inbox_do_mail_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_inbox_do_mail_links FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_inbox_do_mail_links TO service_role;
COMMENT ON TABLE public.payment_inbox_do_mail_links IS 'DBL-0343: DO mail that a person tied to a Bodyshop file. Only shows the mail; the DO amount is not changed.';

-- VOLATILE: _payment_inbox_cached may save a fresh copy of the DO list.
CREATE FUNCTION public.payment_inbox_file_do_mail(p_repair_card_id integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_do numeric; v_event bigint; v_how text; v_copy text; v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT coalesce(s.do_amount, c.do_amount) INTO v_do
    FROM public.bodyshop_repair_cards c LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id WHERE c.id = p_repair_card_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Repair file not found' USING ERRCODE = 'P0002'; END IF;
  SELECT i.file_url INTO v_copy FROM public.bodyshop_step_checklist_items i
   WHERE i.repair_card_id = p_repair_card_id AND i.step = 8 AND i.item_key = 'do_copy' AND nullif(btrim(i.file_url), '') IS NOT NULL LIMIT 1;

  SELECT k.event_id, 'linked' INTO v_event, v_how FROM public.payment_inbox_do_mail_links k WHERE k.repair_card_id = p_repair_card_id AND k.removed_at IS NULL;
  IF v_event IS NULL THEN
    SELECT d.event_id, CASE WHEN d.action = 'applied' THEN 'applied' WHEN d.match_score >= 75 THEN 'matched' ELSE 'weak' END INTO v_event, v_how
      FROM jsonb_to_recordset(public._payment_inbox_cached('do')) AS d(event_id bigint, card_id integer, match_score integer, action text, mail_at timestamptz)
     WHERE d.card_id = p_repair_card_id
     ORDER BY (d.action IS NOT DISTINCT FROM 'applied') DESC, d.match_score DESC NULLS LAST, d.mail_at DESC, d.event_id DESC LIMIT 1;
  END IF;

  WITH e0 AS (SELECT e.id, nullif(btrim(e.match_key), '') AS mk FROM public.insurance_recon_events e WHERE e.id = v_event),
  m AS (
    SELECT e.id, e.email_subject, public._payment_inbox_mail_at(e.source_email_received_at, e.email_date_ist, e.gmail_references) AS mail_at,
           CASE WHEN e.event_type = 'insurance_do' THEN round(coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr), 2) ELSE a.amount END AS amount,
           CASE WHEN e.event_type = 'insurance_do' THEN 1 ELSE a.tier END AS tier, e.payload #> '{extracted_payment,source_facts}' AS facts
      FROM public.insurance_recon_events e JOIN e0 ON e.id = e0.id OR nullif(btrim(e.match_key), '') = e0.mk
      LEFT JOIN LATERAL public._payment_inbox_do_amount(e.payload #> '{extracted_payment,source_facts}') a ON e.event_type = 'mailbox_evidence'
     WHERE e.effective_status = 'active'
       AND (e.id = e0.id OR e.event_type = 'insurance_do'  -- the same mails that the DO list reads
            OR (e.event_type = 'mailbox_evidence'
                AND lower(coalesce(e.evidence_type, '')) ~ '(delivery.?order|insurance_do|liability)'
                AND lower(coalesce(e.evidence_type, '')) !~ '(request|follow|failure|delay|recall|exception|dealer|workshop|surveyor|internal|correspond|mismatch|not_do|commitment|repair)'))
     ORDER BY (e.id = e0.id) DESC, 3 DESC NULLS LAST, e.id DESC LIMIT 10
  )
  SELECT jsonb_build_object(
      'event_id', b.id, 'subject', b.email_subject, 'mail_at', b.mail_at, 'amount', CASE WHEN b.tier <= 5 THEN b.amount END,
      'same', CASE WHEN b.tier <= 5 AND v_do IS NOT NULL THEN abs(b.amount - v_do) <= 1 END,
      'tds', (SELECT coalesce(jsonb_agg(DISTINCT public._payment_inbox_tds_num(q.value)), '[]'::jsonb)
                FROM jsonb_each(CASE WHEN jsonb_typeof(b.facts) = 'object' THEN b.facts ELSE '{}'::jsonb END) q
               WHERE q.key ~* 'tds' AND q.key !~* '(rate|percent)' AND public._payment_inbox_tds_num(q.value) > 0),
      'older', (SELECT coalesce(jsonb_agg(jsonb_build_object('event_id', m.id, 'subject', m.email_subject, 'mail_at', m.mail_at,
                          'amount', CASE WHEN m.tier <= 5 THEN m.amount END) ORDER BY m.mail_at DESC NULLS LAST, m.id DESC), '[]'::jsonb) FROM m WHERE m.id <> v_event))
    INTO v FROM m b WHERE b.id = v_event;

  RETURN jsonb_build_object('can_modify', public.accounts_can_modify(), 'do_amount', v_do, 'copy_path', v_copy, 'how', CASE WHEN v IS NOT NULL THEN v_how END, 'mail', v);
END $function$;

CREATE FUNCTION public.payment_inbox_do_mail_search(p_repair_card_id integer, p_search text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v_reg text; v_do numeric; v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT nullif(public.insurance_recon_reg_norm_for_card_link(c.reg_number), ''), coalesce(s.do_amount, c.do_amount) INTO v_reg, v_do
    FROM public.bodyshop_repair_cards c LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id WHERE c.id = p_repair_card_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Repair file not found' USING ERRCODE = 'P0002'; END IF;
  WITH d AS (
    SELECT x.*, c.reg_number, c.job_card_no, coalesce(x.reg_norm = v_reg, false) AS by_reg, coalesce(x.amount > 0 AND abs(x.amount - v_do) <= 1, false) AS by_amount
      FROM jsonb_to_recordset(public._payment_inbox_cached('do')) AS x(event_id bigint, insurer text, claim_no text, vehicle text, reg_norm text, amount numeric,
             mail_at timestamptz, subject text, card_id integer, match_score integer)
      LEFT JOIN public.bodyshop_repair_cards c ON c.id = x.card_id AND x.card_id <> p_repair_card_id
  ), pick AS (
    SELECT * FROM d
     WHERE CASE WHEN v_q IS NULL THEN d.by_reg OR d.by_amount
                ELSE position(v_q in lower(concat_ws(' ', d.insurer, d.claim_no, d.vehicle, d.reg_norm, d.amount, d.subject))) > 0 END
     ORDER BY d.by_reg DESC, d.by_amount DESC, d.mail_at DESC, d.event_id DESC LIMIT 20
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('event_id', event_id, 'insurer', insurer, 'claim_no', claim_no, 'vehicle', vehicle, 'amount', amount, 'mail_at', mail_at,
           'subject', subject, 'other_file', CASE WHEN reg_number IS NOT NULL OR job_card_no IS NOT NULL THEN coalesce(reg_number, job_card_no) END,
           'reasons', to_jsonb(array_remove(ARRAY[CASE WHEN by_reg THEN 'Car no.' END, CASE WHEN by_amount THEN 'DO amount' END], NULL)))
           ORDER BY by_reg DESC, by_amount DESC, mail_at DESC, event_id DESC), '[]'::jsonb) INTO v FROM pick;
  RETURN v;
END $function$;

CREATE FUNCTION public.payment_inbox_link_do_mail(p_repair_card_id integer, p_event_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE d record; v_actor text; v_other text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  PERFORM 1 FROM public.bodyshop_repair_cards c WHERE c.id = p_repair_card_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Repair file not found' USING ERRCODE = 'P0002'; END IF;
  SELECT x.* INTO d FROM jsonb_to_recordset(public._payment_inbox_cached('do')) AS x(event_id bigint, card_id integer, match_score integer, action text) WHERE x.event_id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'DO mail not found. Search again.' USING ERRCODE = 'P0002'; END IF;
  IF d.card_id <> p_repair_card_id AND (d.action = 'applied' OR d.match_score >= 90) THEN
    SELECT coalesce(c.reg_number, c.job_card_no) INTO v_other FROM public.bodyshop_repair_cards c WHERE c.id = d.card_id;
    RAISE EXCEPTION 'This mail has the claim no. of another file (%).', v_other USING ERRCODE = '23514';
  END IF;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  UPDATE public.payment_inbox_do_mail_links SET removed_at = now(), removed_by = v_actor WHERE repair_card_id = p_repair_card_id AND removed_at IS NULL;
  INSERT INTO public.payment_inbox_do_mail_links (repair_card_id, event_id, created_by) VALUES (p_repair_card_id, p_event_id, v_actor);
  RETURN public.payment_inbox_file_do_mail(p_repair_card_id);
END $function$;

CREATE FUNCTION public.payment_inbox_unlink_do_mail(p_repair_card_id integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE v_actor text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  UPDATE public.payment_inbox_do_mail_links SET removed_at = now(), removed_by = v_actor WHERE repair_card_id = p_repair_card_id AND removed_at IS NULL;
  RETURN public.payment_inbox_file_do_mail(p_repair_card_id);
END $function$;

REVOKE ALL ON FUNCTION public.payment_inbox_file_do_mail(integer), public.payment_inbox_do_mail_search(integer, text),
  public.payment_inbox_link_do_mail(integer, bigint), public.payment_inbox_unlink_do_mail(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payment_inbox_file_do_mail(integer), public.payment_inbox_do_mail_search(integer, text),
  public.payment_inbox_link_do_mail(integer, bigint), public.payment_inbox_unlink_do_mail(integer) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
