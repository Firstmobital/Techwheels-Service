-- DBL-0294: invoice mail, fixes from the independent review of DBL-0293 (before automatic sending is switched on).
--   1. bodyshop_surveyor_email_pick: "confident" (used without a person checking) now always needs the same phone, and
--      an address that is a personal mailbox or at the car's own insurer. Before, a card without a phone could be
--      matched by name alone, and names are compared loosely. Short insurer domains (nic, uiic, hizuno) are known.
--   2. bodyshop_invoice_mail_reserve: the button takes the car before sending, so the automatic mail and a mail by
--      hand can never both go out, also when saving the log fails.
-- Functions only; no existing row is changed. Re-runnable.
-- Rollback: supabase/sql_checks/rollback/bodyshop_invoice_mail_review_fixes_rollback_DBL_0294.sql

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.bodyshop_surveyor_email_pick(p_name text, p_phone text, p_insurer text)
RETURNS TABLE (email text, confident boolean) LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  v_phone text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  v_parts text[] := public.bodyshop_surveyor_name_parts(p_name);
  v_key text;      -- car's insurer, letters only: 'futuregenerali'
  v_first text;    -- its first word: 'future'
BEGIN
  SELECT regexp_replace(lower(s.display_name), '[^a-z]', '', 'g'), lower(split_part(btrim(s.display_name), ' ', 1)) INTO v_key, v_first
    FROM public.settings_insurance_companies s WHERE s.id = public.resolve_settings_insurance_company_id(p_insurer);
  IF v_key IS NULL THEN   -- usual typing on the cards that the insurer list does not know
    IF p_insurer ~* 'future\s*gen' THEN v_key := 'futuregenerali'; v_first := 'future';
    ELSIF p_insurer ~* 'gen[a-z]*\s*cent' THEN v_key := 'generalicentral'; v_first := 'generali';
    END IF;
  END IF;

  RETURN QUERY
  WITH m AS (
    SELECT btrim(l.surveyor_email) AS mail, l.id, l.updated_at,
           -- first part of the domain; insurers that mail from a short name get their full one
           CASE d.label WHEN 'nic' THEN 'nationalinsurance' WHEN 'uiic' THEN 'unitedindia' WHEN 'hizuno' THEN 'zuno' ELSE d.label END AS dom,
           public.bodyshop_surveyor_name_parts(l.surveyor_name) AS parts,
           right(regexp_replace(coalesce(l.surveyor_contact_number, ''), '\D', '', 'g'), 10) AS phone
      FROM public.settings_bodyshop_surveyors l
     CROSS JOIN LATERAL (SELECT regexp_replace(split_part(split_part(lower(btrim(l.surveyor_email)), '@', 2), '.', 1), '[^a-z]', '', 'g') AS label) d
     WHERE btrim(coalesce(l.surveyor_email, '')) LIKE '%_@_%._%'
  ), n AS (
    SELECT m.*, length(v_phone) = 10 AND m.phone = v_phone AS same_phone,
           length(v_phone) = 10 AND length(m.phone) = 10 AND m.phone <> v_phone AS other_phone,
           array_to_string(m.parts, '') = array_to_string(v_parts, '') AS same_name,
           m.dom IN ('gmail', 'googlemail', 'yahoo', 'ymail', 'rediffmail', 'hotmail', 'outlook', 'live', 'icloud') AS personal,
           v_key IS NOT NULL AND (m.dom LIKE v_key || '%' OR (length(v_first) >= 3 AND m.dom LIKE v_first || '%')) AS at_insurer
      FROM m
  ), ok AS (
    SELECT n.mail, n.id, n.updated_at, n.same_name,
           n.same_phone AND cardinality(v_parts) > 0 AND cardinality(n.parts) > 0 AND (n.personal OR n.at_insurer) AS sure,
           v_key IS NOT NULL AND n.dom LIKE v_key || '%' AS own_insurer
      FROM n
     WHERE ((n.same_phone AND (cardinality(v_parts) = 0 OR n.same_name OR v_parts <@ n.parts OR n.parts <@ v_parts))
            OR (cardinality(v_parts) > 0 AND NOT n.same_phone
                AND (n.same_name OR (cardinality(v_parts) >= 2 AND NOT n.other_phone AND v_parts <@ n.parts))))
       -- an address at another insurer is never used for this insurer's car
       AND (v_key IS NULL OR n.dom LIKE v_key || '%' OR NOT EXISTS (
             SELECT 1 FROM public.settings_insurance_companies o
              WHERE regexp_replace(lower(o.display_name), '[^a-z]', '', 'g') <> v_key
                AND (n.dom LIKE regexp_replace(lower(o.display_name), '[^a-z]', '', 'g') || '%'
                     OR (length(split_part(btrim(o.display_name), ' ', 1)) >= 3
                         AND lower(split_part(btrim(o.display_name), ' ', 1)) <> v_first
                         AND n.dom LIKE lower(split_part(btrim(o.display_name), ' ', 1)) || '%'))))
  ), top AS (
    SELECT ok.*, rank() OVER (ORDER BY ok.own_insurer DESC, ok.sure DESC, ok.same_name DESC) AS r FROM ok
  )
  SELECT t.mail,
         t.sure AND (SELECT count(DISTINCT lower(x.mail)) FROM top x WHERE x.r = 1) = 1
         -- insurer not known and more than one address: nobody can tell which one is right
         AND (v_key IS NOT NULL OR (SELECT count(DISTINCT lower(x.mail)) FROM top x) = 1)
    FROM top t WHERE t.r = 1 ORDER BY t.updated_at DESC NULLS LAST, t.id DESC LIMIT 1;
END $$;

-- Called by the button just before sending. p_seen_sent = time of the last sent mail the person was shown.
CREATE OR REPLACE FUNCTION public.bodyshop_invoice_mail_reserve(p_card_id integer, p_seen_sent timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  q public.bodyshop_invoice_mail_auto;
  v_last timestamptz;
  v_me text := 'By hand: ' || coalesce(auth.uid()::text, '');
BEGIN
  IF NOT coalesce(public.bodyshop_step_can_act(p_card_id, 6) OR public.bodyshop_step_can_act(p_card_id, 7), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to send this mail for this car.');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('bodyshop_invoice_mail_claim'));   -- same lock as the automatic sender
  SELECT max(created_at) INTO v_last FROM public.bodyshop_surveyor_emails
   WHERE repair_card_id = p_card_id AND kind = 'invoice_do' AND status = 'sent';
  IF v_last IS NOT NULL AND (p_seen_sent IS NULL OR v_last > p_seen_sent) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This mail has just been sent for this car. Close this window and open it again to see it.');
  END IF;
  SELECT * INTO q FROM public.bodyshop_invoice_mail_auto WHERE repair_card_id = p_card_id;
  IF q.status = 'sending' AND q.note IS DISTINCT FROM v_me AND q.updated_at > now() - interval '15 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This mail is being sent right now. Check again in a few minutes.');
  END IF;
  -- attempts 4 = the automatic sender leaves the car alone from now on
  INSERT INTO public.bodyshop_invoice_mail_auto (repair_card_id, status, attempts, note) VALUES (p_card_id, 'sending', 4, v_me)
  ON CONFLICT (repair_card_id) DO UPDATE SET status = 'sending', attempts = 4, note = excluded.note, updated_at = now();
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_invoice_mail_reserve(integer, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_invoice_mail_reserve(integer, timestamptz) TO authenticated;

NOTIFY pgrst, 'reload schema';
