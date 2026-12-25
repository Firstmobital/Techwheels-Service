-- DBL-0302: Repair Tracker. Claim intimation mail to the insurance company for Non-TMI cars.
--   1. settings_insurance_companies.intimation_email: the insurer's address for claim intimations, kept with the
--      insurer and used for every later car of that insurer until somebody changes it. Separate from claim_email
--      (DBL-0295), because an address in claim_email switches on the automatic invoice / DO mail to it.
--   2. bodyshop_workshop_settings: workshop name, address, contacts, landmark and default CC per branch.
--      The values are data, set on the database, never in this file (public repository).
--   3. bodyshop_claim_intimations: one row per car: the details typed / read from DL and claim form, and the
--      state of the mail (draft, sending, sent, failed, unsure). Written only through the functions below.
--   4. bodyshop_surveyor_emails: new kind 'claim_intimation', so every try is in the car's mail history.
--   5. Functions: _get, _save, _start (staff), _finish, _save_reading, _facts, _take_test (service role only).
-- New column / tables + functions. No existing row is changed. Re-runnable.
-- Rollback: supabase/sql_checks/rollback/bodyshop_claim_intimation_mail_rollback_DBL_0302.sql

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.settings_insurance_companies ADD COLUMN IF NOT EXISTS intimation_email text;
COMMENT ON COLUMN public.settings_insurance_companies.intimation_email IS
  'Insurer''s address(es) for claim intimation mails, comma separated. Reused for every car of this insurer until changed. DBL-0302.';

ALTER TABLE public.bodyshop_surveyor_emails DROP CONSTRAINT IF EXISTS bodyshop_surveyor_emails_kind_check;
ALTER TABLE public.bodyshop_surveyor_emails ADD CONSTRAINT bodyshop_surveyor_emails_kind_check
  CHECK (kind IN ('reinspection', 'invoice_do', 'claim_intimation'));

-- ── Workshop per branch ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bodyshop_workshop_settings (
  branch text PRIMARY KEY CHECK (btrim(branch) <> ''),
  workshop_name text, address text, city text, state text, pincode text, landmark text,
  contact_name text, contact_mobile text, alternate_mobile text, email text,
  intimation_cc text[] NOT NULL DEFAULT '{}',
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.bodyshop_workshop_settings IS
  'Workshop details and default CC per branch (bodyshop_repair_cards.branch) for the claim intimation mail. DBL-0302.';
ALTER TABLE public.bodyshop_workshop_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bodyshop_workshop_settings_select ON public.bodyshop_workshop_settings;
CREATE POLICY bodyshop_workshop_settings_select ON public.bodyshop_workshop_settings FOR SELECT TO authenticated
  USING ((SELECT public.has_module_view('bodyshop_repair')));
REVOKE ALL ON public.bodyshop_workshop_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bodyshop_workshop_settings TO authenticated;
GRANT ALL ON public.bodyshop_workshop_settings TO service_role;

-- "a@b.in, C@D.in; e@f.in" → {a@b.in,c@d.in,e@f.in}; NULL when one of them is not an address.
CREATE OR REPLACE FUNCTION public.bodyshop_mail_list(p text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN bool_and(x ~ '^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$') IS NOT FALSE
              THEN coalesce(array_agg(x ORDER BY o), '{}') END
    FROM (SELECT lower(t.x) AS x, min(t.o) AS o
            FROM regexp_split_to_table(coalesce(p, ''), '[,;\s]+') WITH ORDINALITY t(x, o)
           WHERE t.x <> '' GROUP BY 1) s
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_save_workshop_settings(p_branch text, p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_branch text := btrim(coalesce(p_branch, ''));
  v_cc text[] := public.bodyshop_mail_list(p->>'intimation_cc');
  v_mail text[] := public.bodyshop_mail_list(p->>'email');
BEGIN
  IF NOT coalesce(public.bodyshop_is_step_manager(), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can change Settings.');
  END IF;
  IF v_branch = '' THEN RETURN jsonb_build_object('ok', false, 'error', 'Enter the branch.'); END IF;
  IF v_cc IS NULL OR v_mail IS NULL OR cardinality(v_mail) > 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Check the email addresses.');
  END IF;
  IF btrim(coalesce(p->>'pincode', '')) !~ '^(\d{6})?$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The pincode has 6 digits.');
  END IF;
  INSERT INTO public.bodyshop_workshop_settings AS w (branch, workshop_name, address, city, state, pincode, landmark,
      contact_name, contact_mobile, alternate_mobile, email, intimation_cc, updated_by)
  VALUES (v_branch, nullif(btrim(p->>'workshop_name'), ''), nullif(btrim(p->>'address'), ''), nullif(btrim(p->>'city'), ''),
      nullif(btrim(p->>'state'), ''), nullif(btrim(p->>'pincode'), ''), nullif(btrim(p->>'landmark'), ''),
      nullif(btrim(p->>'contact_name'), ''), nullif(btrim(p->>'contact_mobile'), ''), nullif(btrim(p->>'alternate_mobile'), ''),
      v_mail[1], v_cc, auth.uid())
  ON CONFLICT (branch) DO UPDATE SET workshop_name = excluded.workshop_name, address = excluded.address, city = excluded.city,
      state = excluded.state, pincode = excluded.pincode, landmark = excluded.landmark, contact_name = excluded.contact_name,
      contact_mobile = excluded.contact_mobile, alternate_mobile = excluded.alternate_mobile, email = excluded.email,
      intimation_cc = excluded.intimation_cc, updated_by = excluded.updated_by, updated_at = now();
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (auth.uid(), 'bodyshop_workshop_settings_saved', 'bodyshop_workshop_settings', v_branch, p);
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── One row per car ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bodyshop_claim_intimations (
  repair_card_id integer PRIMARY KEY REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,        -- typed or corrected by staff
  cc text[],                                          -- NULL = the branch's default CC
  reading jsonb,                                      -- read from DL and claim form (never overwrites details)
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sending', 'sent', 'failed', 'unsure')),
  state_at timestamptz NOT NULL DEFAULT now(),
  error text,
  sent_at timestamptz,                                -- last mail that went out
  sent_count integer NOT NULL DEFAULT 0,
  message_id text,
  version integer NOT NULL DEFAULT 1,                 -- goes up with every save
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.bodyshop_claim_intimations IS
  'Claim intimation (Non-TMI) per car: details for the mail, what was read from the documents, and the state of the mail. DBL-0302.';
ALTER TABLE public.bodyshop_claim_intimations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bodyshop_claim_intimations_select ON public.bodyshop_claim_intimations;
CREATE POLICY bodyshop_claim_intimations_select ON public.bodyshop_claim_intimations FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
REVOKE ALL ON public.bodyshop_claim_intimations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bodyshop_claim_intimations TO authenticated;
GRANT ALL ON public.bodyshop_claim_intimations TO service_role;

-- Everything the form and the mail need. Internal: no permission check here.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_facts(p_card_id integer, p_user uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  q public.bodyshop_claim_intimations;
  w public.bodyshop_workshop_settings;
  i record;
  v_model text;
  v_idv numeric;
  v_reg text;
  v_name text;
  v_phone text;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO q FROM public.bodyshop_claim_intimations WHERE repair_card_id = p_card_id;
  SELECT * INTO w FROM public.bodyshop_workshop_settings x WHERE lower(btrim(x.branch)) = lower(btrim(coalesce(k.branch, ''))) LIMIT 1;
  SELECT s.id, s.display_name, s.intimation_email, s.claim_email INTO i FROM public.settings_insurance_companies s
   WHERE s.id = public.resolve_settings_insurance_company_id(k.insurance_company);
  SELECT nullif(btrim(r.model), '') INTO v_model FROM public.service_reception_entries r WHERE r.id = k.reception_entry_id;
  v_reg := upper(regexp_replace(coalesce(k.reg_number, ''), '\s', '', 'g'));
  IF v_reg <> '' THEN
    SELECT a.idv, coalesce(v_model, nullif(btrim(a.model), '')) INTO v_idv, v_model FROM public.all_service_data a
     WHERE upper(btrim(a.vehicle_registration_number)) = v_reg ORDER BY a.idv IS NULL, a.id DESC LIMIT 1;
    IF NOT FOUND THEN
      SELECT nullif(btrim(r.model), '') INTO v_model FROM public.service_reception_entries r WHERE r.id = k.reception_entry_id;
    END IF;
  END IF;
  SELECT nullif(btrim(u.full_name), '') INTO v_name FROM public.users u WHERE u.id = p_user;
  SELECT nullif(btrim(e.mobile_no), '') INTO v_phone FROM public.user_employee_links l
    JOIN public.employee_master e ON upper(btrim(e.employee_code)) = upper(btrim(l.employee_code))
   WHERE l.user_id = p_user AND coalesce(l.is_active, true) AND btrim(coalesce(e.mobile_no, '')) <> '' LIMIT 1;

  RETURN jsonb_build_object(
    'card', jsonb_build_object('id', k.id, 'reg_number', k.reg_number, 'job_card_no', k.job_card_no, 'customer_name', k.customer_name,
      'customer_phone', k.customer_phone, 'insurance_type', k.insurance_type, 'insurance_company', k.insurance_company,
      'policy_no', k.insurance_policy_no, 'policy_valid_till', k.insurance_valid_date, 'estimate_amount', k.estimated_amount,
      'claim_intimation_no', k.claim_intimation_no, 'claim_intimated_at', k.claim_intimated_at,
      'active', k.overall_status = 'active',
      'insurance', coalesce(k.payment_type, 'insurance') = 'insurance' AND lower(btrim(coalesce(k.customer_type, ''))) NOT IN ('cash', 'foc'),
      'branch', k.branch),
    'suggest', jsonb_build_object('make_model', v_model, 'idv', CASE WHEN v_idv > 0 THEN v_idv END,
      'intimator_name', v_name, 'intimator_mobile', v_phone),
    'insurer', CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object('id', i.id, 'name', i.display_name,
      'email', nullif(btrim(i.intimation_email), ''), 'claim_email', nullif(btrim(i.claim_email), '')) END,
    'workshop', CASE WHEN w.branch IS NULL THEN NULL ELSE to_jsonb(w) - 'updated_by' - 'updated_at' END,
    'documents', coalesce((SELECT jsonb_object_agg(d.doc_key, to_jsonb(d) - 'doc_key') FROM (
        SELECT DISTINCT ON (x.doc_key) x.doc_key, x.id, x.file_name, x.content_type, x.file_size_bytes AS bytes,
               x.storage_bucket, x.storage_path, x.drive_file_id, x.drive_url
          FROM public.bodyshop_repair_card_documents x
         WHERE x.repair_card_id = p_card_id AND x.doc_key IN ('doc_claim_form', 'doc_estimate', 'doc_dl', 'doc_dl_back')
         ORDER BY x.doc_key, x.uploaded_at DESC NULLS LAST, x.id DESC) d), '{}'::jsonb),
    'saved', CASE WHEN q.repair_card_id IS NULL THEN NULL ELSE jsonb_build_object('details', q.details, 'cc', to_jsonb(q.cc),
      'reading', q.reading, 'error', q.error, 'sent_at', q.sent_at, 'sent_count', q.sent_count, 'version', q.version,
      -- a mail that never reported back may or may not have gone out
      'status', CASE WHEN q.status = 'sending' AND q.state_at < now() - interval '10 minutes' THEN 'unsure' ELSE q.status END) END);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_get(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb;
BEGIN
  IF NOT coalesce(public.bodyshop_step_can_act(p_card_id, 3), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to send the claim intimation for this car.');
  END IF;
  v := public.bodyshop_claim_intimation_facts(p_card_id, auth.uid());
  IF v IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  RETURN v || jsonb_build_object('ok', true);
END $$;

-- Saves the draft. A new insurer address is saved with the insurer, for all later cars.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_save(p_card_id integer, p_details jsonb, p_insurer_email text, p_cc text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_to text[] := public.bodyshop_mail_list(p_insurer_email);
  v_cc text[] := public.bodyshop_mail_list(p_cc);
  v_id bigint;
  v_old text;
  v_version integer;
BEGIN
  IF NOT coalesce(public.bodyshop_step_can_act(p_card_id, 3), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to send the claim intimation for this car.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND OR k.overall_status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This car is not active any more.');
  END IF;
  IF p_details IS NULL OR jsonb_typeof(p_details) <> 'object' OR length(p_details::text) > 20000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The details could not be saved.');
  END IF;
  IF v_to IS NULL OR v_cc IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Check the email addresses.');
  END IF;

  IF cardinality(v_to) > 0 THEN
    v_id := public.resolve_settings_insurance_company_id(k.insurance_company);
    IF v_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Choose the insurance company from the list on the car first.');
    END IF;
    SELECT intimation_email INTO v_old FROM public.settings_insurance_companies WHERE id = v_id FOR UPDATE;
    IF public.bodyshop_mail_list(v_old) IS DISTINCT FROM v_to THEN
      UPDATE public.settings_insurance_companies SET intimation_email = array_to_string(v_to, ', '), updated_at = now() WHERE id = v_id;
      INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
      VALUES (auth.uid(), 'insurer_intimation_email_changed', 'settings_insurance_companies', v_id::text,
              jsonb_build_object('old', v_old, 'new', array_to_string(v_to, ', '), 'repair_card_id', p_card_id));
    END IF;
  END IF;

  INSERT INTO public.bodyshop_claim_intimations AS q (repair_card_id, details, cc, updated_by)
  VALUES (p_card_id, p_details, v_cc, auth.uid())
  ON CONFLICT (repair_card_id) DO UPDATE SET details = excluded.details, cc = excluded.cc, updated_by = excluded.updated_by,
      updated_at = now(), version = q.version + 1
  RETURNING version INTO v_version;
  RETURN jsonb_build_object('ok', true, 'version', v_version);
END $$;

-- Takes the car for sending. Two people (or two clicks) can never both get ok = true.
-- p_confirm: the person confirmed that a mail may go although one was already sent, may have gone, or was done by hand.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_start(p_card_id integer, p_version integer, p_seen_sent timestamptz, p_confirm boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  q public.bodyshop_claim_intimations;
BEGIN
  IF NOT coalesce(public.bodyshop_step_can_act(p_card_id, 3), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to send the claim intimation for this car.');
  END IF;
  SELECT * INTO q FROM public.bodyshop_claim_intimations WHERE repair_card_id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Save the details first.'); END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF k.overall_status <> 'active' OR coalesce(k.payment_type, 'insurance') <> 'insurance'
     OR lower(btrim(coalesce(k.customer_type, ''))) IN ('cash', 'foc') OR k.insurance_type IS DISTINCT FROM 'Non-TMI' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The claim intimation mail is only for active insurance cars with policy type Non-TMI.');
  END IF;
  IF q.status = 'sending' AND q.state_at > now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This mail is being sent right now. Check again in a few minutes.');
  END IF;
  IF q.sent_at IS DISTINCT FROM p_seen_sent THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This mail has just been sent for this car. Close this window and open it again to see it.');
  END IF;
  IF q.version IS DISTINCT FROM p_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Somebody changed the details just now. Close this window, open it again and check them.');
  END IF;
  IF NOT coalesce(p_confirm, false) AND (q.sent_at IS NOT NULL OR q.status IN ('sending', 'unsure')
       OR btrim(coalesce(k.claim_intimation_no, '')) <> '' OR k.claim_intimated_at IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'needs_confirm', true,
      'error', 'This claim may already have been intimated. Tick the box to confirm that the mail should go anyway.');
  END IF;
  UPDATE public.bodyshop_claim_intimations SET status = 'sending', state_at = now(), error = NULL WHERE repair_card_id = p_card_id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- Result of one try (service role only). 'unsure' = the connection broke while the mail was being handed over.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_finish(
  p_card_id integer, p_user uuid, p_status text, p_to text[], p_cc text[], p_subject text, p_body_text text,
  p_attachments jsonb, p_error text DEFAULT NULL, p_message_id text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('sent', 'failed', 'unsure') THEN RAISE EXCEPTION 'Invalid status %', p_status USING ERRCODE = '22023'; END IF;
  INSERT INTO public.bodyshop_surveyor_emails (repair_card_id, kind, status, to_emails, cc_emails, subject, body_text, attachments, error, sent_by)
  VALUES (p_card_id, 'claim_intimation', CASE WHEN p_status = 'sent' THEN 'sent' ELSE 'failed' END, p_to, coalesce(p_cc, '{}'), p_subject,
          left(p_body_text, 20000), coalesce(p_attachments, '[]'::jsonb), left(p_error, 2000), p_user);
  UPDATE public.bodyshop_claim_intimations SET status = p_status, state_at = now(), error = left(p_error, 2000),
      sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE sent_at END,
      sent_count = sent_count + CASE WHEN p_status = 'sent' THEN 1 ELSE 0 END,
      message_id = CASE WHEN p_status = 'sent' THEN p_message_id ELSE message_id END
   WHERE repair_card_id = p_card_id;
  IF p_status = 'sent' THEN
    -- the first intimation counts; a time typed by hand is kept
    UPDATE public.bodyshop_repair_cards SET claim_intimated_at = now(), updated_at = now() WHERE id = p_card_id AND claim_intimated_at IS NULL;
    INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
    VALUES (p_user, 'bodyshop_claim_intimation_mail_sent', 'bodyshop_repair_card', p_card_id::text,
            jsonb_build_object('to', p_to, 'cc', p_cc, 'message_id', p_message_id));
  END IF;
END $$;

-- What was read from the documents (service role only).
CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_save_reading(p_card_id integer, p_reading jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  INSERT INTO public.bodyshop_claim_intimations (repair_card_id, reading) VALUES (p_card_id, p_reading)
  ON CONFLICT (repair_card_id) DO UPDATE SET reading = excluded.reading
$$;

-- One trial: bodyshop_step_config.surveyor_mail.intimation_test = {"card_id": 1, "details": {…}} mails that car's
-- intimation to the workshop's own mailbox only and logs nothing on the car. Taken once.
CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_take_test()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb;
BEGIN
  SELECT surveyor_mail->'intimation_test' INTO v FROM public.bodyshop_step_config WHERE id = 1 FOR UPDATE;
  IF v IS NULL THEN RETURN NULL; END IF;
  UPDATE public.bodyshop_step_config SET surveyor_mail = surveyor_mail - 'intimation_test' WHERE id = 1;
  RETURN jsonb_build_object('test', v, 'facts', public.bodyshop_claim_intimation_facts((v->>'card_id')::integer, NULL));
END $$;

-- ── Who may call what ───────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.bodyshop_mail_list(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_save_workshop_settings(text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_claim_intimation_get(integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_claim_intimation_save(integer, jsonb, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_claim_intimation_start(integer, integer, timestamptz, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_mail_list(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_save_workshop_settings(text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_intimation_get(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_intimation_save(integer, jsonb, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_intimation_start(integer, integer, timestamptz, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_claim_intimation_facts(integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_claim_intimation_finish(integer, uuid, text, text[], text[], text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_claim_intimation_save_reading(integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_claim_intimation_take_test() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_intimation_facts(integer, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_intimation_finish(integer, uuid, text, text[], text[], text, text, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_intimation_save_reading(integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_intimation_take_test() TO service_role;
