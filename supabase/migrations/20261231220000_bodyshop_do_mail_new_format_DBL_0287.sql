-- DBL-0287: the car page also recognises DO emails in the format Dot sends since 9 Dec 2026
-- (event_type 'mailbox_evidence' with a delivery-order evidence_type). Payment Inbox already reads them.
-- Real delivery orders only: requests, follow-ups, recalls, conditional DOs and liability approvals do not count.
-- Who may see the emails is unchanged (bodyshop_mailbox_do stays SECURITY INVOKER: Accounts, Recovery, admin).

CREATE OR REPLACE FUNCTION public.bodyshop_is_do_mail(p_event_type text, p_evidence_type text, p_status text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT p_event_type = 'insurance_do'
      OR (p_event_type = 'mailbox_evidence' AND coalesce(p_status, 'active') = 'active'
          AND lower(coalesce(p_evidence_type, '')) ~ '(delivery.?order|insurance_do)'
          AND lower(coalesce(p_evidence_type, '')) !~ '(request|follow|failure|delay|recall|exception|dealer|workshop|surveyor|internal|correspond|mismatch|not_do|commitment|repair|conditional|document)')
$function$;
REVOKE ALL ON FUNCTION public.bodyshop_is_do_mail(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_is_do_mail(text, text, text) TO authenticated, service_role;

-- Pure text/number helpers of Payment Inbox (they read no table); bodyshop_mailbox_do runs as the signed-in user.
GRANT EXECUTE ON FUNCTION public._payment_inbox_num(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public._payment_inbox_do_amount(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public._payment_inbox_mail_at(timestamptz, date, text) TO authenticated;

-- The best DO email of the car: one with an amount first, then the newest by mail date (same rule as Payment Inbox;
-- old mails are still being read in, so the order they arrived in says nothing). For the same day the 'insurance_do'
-- record wins: the mailbox copy can hold the amount before the policy excess.
CREATE OR REPLACE FUNCTION public.bodyshop_mailbox_do(p_card_id integer)
 RETURNS TABLE(event_id bigint, claim_no text, insurer text, do_amount numeric, email_date date, email_subject text, matched_by text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_id integer;
  v_claim text;
BEGIN
  SELECT c.id, public.normalize_insurance_claim_no(c.claim_intimation_no) INTO v_id, v_claim
    FROM public.bodyshop_repair_cards c WHERE c.id = p_card_id;   -- RLS applies
  IF v_id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT y.id, y.claim, y.ins, y.amt, coalesce(y.mail_day, (y.mail_at AT TIME ZONE 'Asia/Kolkata')::date), y.subj, y.how
    FROM (
      SELECT z.id, z.claim, z.ins, coalesce(z.do_inr, a.amount, z.mail_do_inr) amt, z.mail_day, z.subj, z.how, z.booked,
             coalesce(public._payment_inbox_mail_at(z.received, z.mail_day, z.refs), z.ingested) mail_at
        FROM (
          SELECT e.id, coalesce(e.claim_raw, e.claim_norm) claim, e.insurer ins, e.do_amount_inr do_inr, s.mail_do_inr,
                 e.email_date_ist AS mail_day, e.email_subject subj, 'matcher'::text how, e.source_email_received_at received,
                 e.gmail_references refs, e.ingested_at ingested, e.payload pl, e.event_type = 'insurance_do' AS booked
            FROM public.insurance_recon_claim_status s
            JOIN public.insurance_recon_events e ON e.match_key = s.match_key
           WHERE s.repair_card_id = v_id AND public.bodyshop_is_do_mail(e.event_type, e.evidence_type, e.effective_status)
          UNION ALL
          SELECT e.id, coalesce(e.claim_raw, e.claim_norm), e.insurer, e.do_amount_inr, s.mail_do_inr,
                 e.email_date_ist, e.email_subject, 'claim_no', e.source_email_received_at,
                 e.gmail_references, e.ingested_at, e.payload, e.event_type = 'insurance_do'
            FROM public.insurance_recon_events e
            LEFT JOIN public.insurance_recon_claim_status s ON s.match_key = e.match_key
           WHERE e.claim_norm = v_claim AND s.repair_card_id IS DISTINCT FROM v_id
             AND public.bodyshop_is_do_mail(e.event_type, e.evidence_type, e.effective_status)
        ) z
        LEFT JOIN LATERAL public._payment_inbox_do_amount(z.pl #> '{extracted_payment,source_facts}') a ON true
    ) y
   ORDER BY (coalesce(y.amt, 0) > 0) DESC, (y.mail_at AT TIME ZONE 'Asia/Kolkata')::date DESC, y.booked DESC, y.mail_at DESC, y.id DESC
   LIMIT 1;
END $function$;

-- Step 8 "DO copy" tick: only its two e.event_type tests change; the rest of the function is left as it is live.
DO $do$
DECLARE
  v text := pg_get_functiondef('public.bodyshop_step_item_auto(public.bodyshop_repair_cards,text)'::regprocedure);
  c_old constant text := 'e.event_type = ''insurance_do''';
BEGIN
  IF (length(v) - length(replace(v, c_old, ''))) / length(c_old) <> 2 THEN
    RAISE EXCEPTION 'bodyshop_step_item_auto is not as expected; nothing changed';
  END IF;
  EXECUTE replace(v, c_old, 'public.bodyshop_is_do_mail(e.event_type, e.evidence_type, e.effective_status)');
END $do$;
