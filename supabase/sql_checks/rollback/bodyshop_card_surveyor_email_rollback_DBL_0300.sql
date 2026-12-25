-- Rollback for DBL-0300: the suggestion function goes back to its previous body (DBL-0295).
-- The column bodyshop_repair_cards.surveyor_email stays (no data is removed); nothing reads it after this.
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.bodyshop_surveyor_email_suggestion(p_card_id integer)
 RETURNS TABLE(email text, source text, surveyor_name text, surveyor_contact text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  k public.bodyshop_repair_cards;
  v_email text;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT p.email INTO v_email FROM public.bodyshop_surveyor_email_pick(k.surveyor_name, k.surveyor_contact, k.insurance_company) p;
  IF v_email IS NOT NULL THEN
    RETURN QUERY SELECT v_email, 'surveyor_list'::text, k.surveyor_name, k.surveyor_contact;
    RETURN;
  END IF;
  -- same surveyor (phone and name) and same insurer; invoice mails also go to the insurer, so they are no source
  SELECT e.to_emails[1] INTO v_email
    FROM public.bodyshop_surveyor_emails e JOIN public.bodyshop_repair_cards o ON o.id = e.repair_card_id
   WHERE e.status = 'sent' AND e.kind = 'reinspection'
     AND lower(btrim(coalesce(e.surveyor_name, ''))) = lower(btrim(coalesce(k.surveyor_name, '')))
     AND right(regexp_replace(coalesce(e.surveyor_contact, ''), '\D', '', 'g'), 10) = right(regexp_replace(coalesce(k.surveyor_contact, ''), '\D', '', 'g'), 10)
     AND btrim(coalesce(k.surveyor_name, '') || coalesce(k.surveyor_contact, '')) <> ''
     AND lower(btrim(coalesce(o.insurance_company, ''))) = lower(btrim(coalesce(k.insurance_company, '')))
   ORDER BY e.created_at DESC LIMIT 1;
  RETURN QUERY SELECT v_email, CASE WHEN v_email IS NULL THEN 'none' ELSE 'last_used' END, k.surveyor_name, k.surveyor_contact;
END $function$;
