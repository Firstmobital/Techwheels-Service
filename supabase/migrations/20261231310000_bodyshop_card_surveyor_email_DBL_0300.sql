-- DBL-0300: Repair Tracker. The surveyor's email on the car.
-- The Survey & approval form had the surveyor's name and phone but no email. The car card gets a new column
-- surveyor_email (text, may be empty). The form fills it from the surveyor list (settings_bodyshop_surveyors:
-- name, mobile and email) when a surveyor is picked or typed, and saves it with the survey details.
-- The re-inspection and invoice / DO mails take the address saved on the car first (source 'card'); without it
-- they keep the old order: surveyor list, then the last address used for this surveyor.
--
-- New nullable column + CREATE OR REPLACE of one function. No existing data is changed.
-- Rollback: supabase/sql_checks/rollback/bodyshop_card_surveyor_email_rollback_DBL_0300.sql

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.bodyshop_repair_cards ADD COLUMN IF NOT EXISTS surveyor_email text;
COMMENT ON COLUMN public.bodyshop_repair_cards.surveyor_email IS
  'DBL-0300: surveyor''s email for this car (filled from the surveyor list or typed on the Survey & approval form). Used first for the re-inspection and invoice / DO mails.';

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
  -- DBL-0300: the address saved on the car comes first
  IF btrim(coalesce(k.surveyor_email, '')) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN QUERY SELECT btrim(k.surveyor_email), 'card'::text, k.surveyor_name, k.surveyor_contact;
    RETURN;
  END IF;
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
