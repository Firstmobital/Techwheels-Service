-- DBL-0209 · Bodyshop Repair Tracker: invoice copy + "car ready for re-inspection" email to the surveyor.
--
-- With DBL-0204 (edited in the same branch) the order is now: step 6 "Make the invoice", then step 7
-- "Re-inspection". Step 6 asks for an "Invoice copy uploaded" (document key doc_invoice); step 7 starts
-- with "Re-inspection email sent to surveyor", which ticks itself once the email below went out.
--
-- The email is sent from the car screen through the existing send-transactional-email function (Resend),
-- with the invoice copy and the chosen photos attached. Each attempt (sent or failed) is logged here.
--
-- Not applied — for owner review. Apply after DBL-0204 … DBL-0208.
--   1. bodyshop_repair_card_documents: doc_key check widened with 'doc_invoice' (existing rows untouched).
--   2. Table bodyshop_surveyor_emails (log; read where the card is visible; written by the RPC only).
--   3. bodyshop_surveyor_email_suggestion(card): surveyor email from the surveyor list, else the last one used.
--   4. bodyshop_log_surveyor_email(...): logs an attempt (caller must be able to act on step 6 or 7).
-- Re-runnable.

-- ── 1. Invoice copy as a card document ──────────────────────────────────────
ALTER TABLE public.bodyshop_repair_card_documents DROP CONSTRAINT IF EXISTS bodyshop_repair_card_documents_doc_key_check;
ALTER TABLE public.bodyshop_repair_card_documents ADD CONSTRAINT bodyshop_repair_card_documents_doc_key_check
  CHECK (doc_key = ANY (ARRAY['doc_claim_form', 'doc_rc', 'doc_rc_back', 'doc_insurance', 'doc_dl', 'doc_dl_back',
    'doc_aadhaar', 'doc_aadhaar_back', 'doc_pan', 'doc_kyc', 'doc_gst', 'doc_company_pan', 'doc_bank_detail',
    'doc_tp_affidavit', 'doc_towing_bill', 'doc_estimate', 'doc_survey_approval', 'doc_job_card', 'job_card',
    'doc_invoice']::text[]));

-- ── 2. Email log ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bodyshop_surveyor_emails (
  id bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'reinspection' CHECK (kind IN ('reinspection')),
  status text NOT NULL CHECK (status IN ('sent', 'failed')),
  to_emails text[] NOT NULL,
  cc_emails text[] NOT NULL DEFAULT '{}',
  subject text NOT NULL,
  body_text text,
  -- [{ "kind": "invoice"|"photo", "filename", "bucket", "storage_path", "drive_file_id", "bytes" }]
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  surveyor_name text,
  surveyor_contact text,
  error text,
  sent_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bodyshop_surveyor_emails_to_not_empty CHECK (cardinality(to_emails) > 0)
);
CREATE INDEX IF NOT EXISTS bodyshop_surveyor_emails_card_idx ON public.bodyshop_surveyor_emails (repair_card_id, created_at DESC);
COMMENT ON TABLE public.bodyshop_surveyor_emails IS
  'Repair Tracker: emails to the insurance surveyor (re-inspection request with invoice and photos). DBL-0209.';

ALTER TABLE public.bodyshop_surveyor_emails ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bodyshop_surveyor_emails_select ON public.bodyshop_surveyor_emails;
CREATE POLICY bodyshop_surveyor_emails_select ON public.bodyshop_surveyor_emails FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
DROP POLICY IF EXISTS bodyshop_surveyor_emails_insert ON public.bodyshop_surveyor_emails;
CREATE POLICY bodyshop_surveyor_emails_insert ON public.bodyshop_surveyor_emails FOR INSERT TO authenticated
  WITH CHECK (sent_by = auth.uid()
              AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id)
              AND (public.bodyshop_step_can_act(repair_card_id, 6) OR public.bodyshop_step_can_act(repair_card_id, 7)));
REVOKE ALL ON public.bodyshop_surveyor_emails FROM anon, authenticated;
GRANT SELECT ON public.bodyshop_surveyor_emails TO authenticated;
GRANT INSERT (repair_card_id, kind, status, to_emails, cc_emails, subject, body_text, attachments,
              surveyor_name, surveyor_contact, error, sent_by) ON public.bodyshop_surveyor_emails TO authenticated;
GRANT USAGE ON SEQUENCE public.bodyshop_surveyor_emails_id_seq TO authenticated;

-- ── 3. Which address to send to ─────────────────────────────────────────────
-- The card keeps the surveyor as free text (surveyor_name / surveyor_contact). Match the surveyor list
-- (settings_bodyshop_surveyors) on the last 10 digits of the phone, else on the name; when the list has no
-- email, offer the address last used for this surveyor. Runs with the caller's rights (list + card RLS).
CREATE OR REPLACE FUNCTION public.bodyshop_surveyor_email_suggestion(p_card_id integer)
RETURNS TABLE (email text, source text, surveyor_name text, surveyor_contact text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_phone text;
  v_name text;
  v_email text;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN; END IF;
  v_phone := right(regexp_replace(coalesce(k.surveyor_contact, ''), '\D', '', 'g'), 10);
  v_name := lower(btrim(coalesce(k.surveyor_name, '')));

  SELECT btrim(s.surveyor_email) INTO v_email
    FROM public.settings_bodyshop_surveyors s
   WHERE btrim(coalesce(s.surveyor_email, '')) LIKE '%_@_%._%'
     AND ((length(v_phone) = 10 AND right(regexp_replace(s.surveyor_contact_number, '\D', '', 'g'), 10) = v_phone)
          OR (v_name <> '' AND lower(btrim(s.surveyor_name)) = v_name))
   ORDER BY (length(v_phone) = 10 AND right(regexp_replace(s.surveyor_contact_number, '\D', '', 'g'), 10) = v_phone) DESC,
            s.updated_at DESC
   LIMIT 1;
  IF v_email IS NOT NULL THEN
    RETURN QUERY SELECT v_email, 'surveyor_list'::text, k.surveyor_name, k.surveyor_contact;
    RETURN;
  END IF;

  SELECT e.to_emails[1] INTO v_email
    FROM public.bodyshop_surveyor_emails e
   WHERE e.status = 'sent'
     AND ((length(v_phone) = 10 AND right(regexp_replace(coalesce(e.surveyor_contact, ''), '\D', '', 'g'), 10) = v_phone)
          OR (v_name <> '' AND lower(btrim(coalesce(e.surveyor_name, ''))) = v_name))
   ORDER BY e.created_at DESC
   LIMIT 1;
  RETURN QUERY SELECT v_email, CASE WHEN v_email IS NULL THEN 'none' ELSE 'last_used' END, k.surveyor_name, k.surveyor_contact;
END $$;

-- ── 4. Log an attempt ───────────────────────────────────────────────────────
-- Called by the car screen right after send-transactional-email answered (sent or failed).
CREATE OR REPLACE FUNCTION public.bodyshop_log_surveyor_email(
  p_card_id integer, p_status text, p_to text[], p_cc text[], p_subject text, p_body_text text,
  p_attachments jsonb, p_error text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_to text[];
  v_cc text[];
  v_id bigint;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF NOT (public.bodyshop_step_can_act(p_card_id, 6) OR public.bodyshop_step_can_act(p_card_id, 7)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to email the surveyor for this car.');
  END IF;
  IF p_status NOT IN ('sent', 'failed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Unknown email status.');
  END IF;
  SELECT coalesce(array_agg(DISTINCT lower(btrim(x))), '{}') INTO v_to FROM unnest(coalesce(p_to, '{}')) x WHERE btrim(x) <> '';
  SELECT coalesce(array_agg(DISTINCT lower(btrim(x))), '{}') INTO v_cc FROM unnest(coalesce(p_cc, '{}')) x WHERE btrim(x) <> '';
  IF cardinality(v_to) = 0 OR EXISTS (SELECT 1 FROM unnest(v_to || v_cc) x WHERE x !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Enter valid email addresses.');
  END IF;
  IF btrim(coalesce(p_subject, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The email needs a subject.');
  END IF;
  IF p_attachments IS NOT NULL AND jsonb_typeof(p_attachments) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Attachments must be a list.');
  END IF;

  INSERT INTO public.bodyshop_surveyor_emails (repair_card_id, kind, status, to_emails, cc_emails, subject, body_text,
                                              attachments, surveyor_name, surveyor_contact, error, sent_by)
  VALUES (p_card_id, 'reinspection', p_status, v_to, v_cc, btrim(p_subject), left(p_body_text, 20000),
          coalesce(p_attachments, '[]'::jsonb), k.surveyor_name, k.surveyor_contact,
          CASE WHEN p_status = 'failed' THEN left(coalesce(p_error, 'Unknown error'), 2000) END, auth.uid())
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_surveyor_email_suggestion(integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_log_surveyor_email(integer, text, text[], text[], text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_surveyor_email_suggestion(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_log_surveyor_email(integer, text, text[], text[], text, text, jsonb, text) TO authenticated;
