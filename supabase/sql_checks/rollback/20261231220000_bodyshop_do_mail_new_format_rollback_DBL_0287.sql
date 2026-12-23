-- Rollback DBL-0287: back to the old-format DO emails only (bodyshop_mailbox_do as in DBL-0286).
DO $do$
BEGIN
  EXECUTE replace(pg_get_functiondef('public.bodyshop_step_item_auto(public.bodyshop_repair_cards,text)'::regprocedure),
    'public.bodyshop_is_do_mail(e.event_type, e.evidence_type, e.effective_status)', 'e.event_type = ''insurance_do''');
END $do$;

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
  SELECT z.id, z.claim, z.ins, z.amt, z.dt, z.subj, z.how
    FROM (
      SELECT e.id, coalesce(e.claim_raw, e.claim_norm) claim, e.insurer ins, coalesce(e.do_amount_inr, s.mail_do_inr) amt,
             coalesce(e.email_date_ist, e.ingested_at::date) dt, e.email_subject subj, 'matcher'::text how, e.ingested_at
        FROM public.insurance_recon_claim_status s
        JOIN public.insurance_recon_events e ON e.match_key = s.match_key
       WHERE s.repair_card_id = v_id AND e.event_type = 'insurance_do'
      UNION ALL
      SELECT e.id, coalesce(e.claim_raw, e.claim_norm), e.insurer, coalesce(e.do_amount_inr, s.mail_do_inr),
             coalesce(e.email_date_ist, e.ingested_at::date), e.email_subject, 'claim_no', e.ingested_at
        FROM public.insurance_recon_events e
        LEFT JOIN public.insurance_recon_claim_status s ON s.match_key = e.match_key
       WHERE e.claim_norm = v_claim AND e.event_type = 'insurance_do' AND s.repair_card_id IS DISTINCT FROM v_id
    ) z
   ORDER BY z.ingested_at DESC
   LIMIT 1;
END $function$;

DROP FUNCTION IF EXISTS public.bodyshop_is_do_mail(text, text, text);
REVOKE EXECUTE ON FUNCTION public._payment_inbox_num(jsonb) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public._payment_inbox_do_amount(jsonb) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public._payment_inbox_mail_at(timestamptz, date, text) FROM authenticated;
