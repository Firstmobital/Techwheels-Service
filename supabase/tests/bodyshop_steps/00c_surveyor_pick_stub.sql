-- Local-only stand-in for public.bodyshop_surveyor_email_pick (DBL-0295/0296 in production need the insurer list,
-- which the stub schema does not have). Same contract: a list address by same phone, else same name.
CREATE OR REPLACE FUNCTION public.bodyshop_surveyor_email_pick(p_name text, p_phone text, p_insurer text)
RETURNS TABLE (email text, confident boolean) LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT btrim(s.surveyor_email), true
    FROM public.settings_bodyshop_surveyors s
   WHERE btrim(coalesce(s.surveyor_email, '')) LIKE '%_@_%._%'
     AND ((length(right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10)) = 10
           AND right(regexp_replace(s.surveyor_contact_number, '\D', '', 'g'), 10) = right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10))
          OR (btrim(coalesce(p_name, '')) <> '' AND lower(btrim(s.surveyor_name)) = lower(btrim(p_name))))
   ORDER BY s.updated_at DESC NULLS LAST LIMIT 1
$$;
