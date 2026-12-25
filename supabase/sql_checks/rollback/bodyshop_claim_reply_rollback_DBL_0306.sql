-- Rollback of DBL-0306. Values already written on cars stay. The history of answers and the default intimator are dropped.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'bodyshop-claim-reply-tick';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.bodyshop_claim_reply_tick();
DROP FUNCTION IF EXISTS public.bodyshop_claim_reply_take_test(text);
DROP FUNCTION IF EXISTS public.bodyshop_claim_reply_finish(bigint, jsonb, text);
DROP FUNCTION IF EXISTS public.bodyshop_claim_reply_take();
DROP FUNCTION IF EXISTS public.bodyshop_claim_reply_job(bigint, integer);
DROP FUNCTION IF EXISTS public.bodyshop_claim_reply_new();
DROP TABLE IF EXISTS public.bodyshop_claim_replies;

-- the two functions as in DBL-0302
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

ALTER TABLE public.bodyshop_workshop_settings DROP COLUMN IF EXISTS intimator_mobile;
ALTER TABLE public.bodyshop_workshop_settings DROP COLUMN IF EXISTS intimator_name;
