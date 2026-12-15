-- DBL-0236: hardening of the admin customer-approval bypass (DBL-0235), from the review of that change.
--
-- 1. Only the customer (customer app) or an admin (bypass button) can approve the approval copy.
--    Staff can update bodyshop_repair_cards directly under RLS, so until now anyone with card edit rights could
--    write customer_survey_approval_status = 'approved' / doc_survey_approval = true themselves; the history then
--    told the customer "You approved". The guard trigger now refuses those two changes when they come straight from
--    a signed-in app session (current_user authenticated / anon). The customer's RPC and the admin bypass RPC are
--    SECURITY DEFINER, so they run as the owner and are not affected; nothing in the web or app writes these values
--    directly (checked: only the two RPCs set them).
-- 2. The bypass record (who / when / why) can no longer be cleared or changed by hand while the approval stays
--    approved. It is still cleared automatically when the approval goes back to pending / rejected.
-- 3. The customer app no longer receives the admin's reason, name or user id: customer_get_repair_card strips
--    customer_survey_bypass_reason, customer_survey_bypassed_by, customer_survey_bypassed_by_name (it keeps
--    customer_survey_bypassed_at, which the app uses for "Approved by the workshop on your behalf").
--    The function is otherwise the live definition, unchanged.
--
-- No table or column change; nothing deleted. Rollback: re-run trg_bodyshop_survey_bypass_guard from DBL-0235 and
-- customer_get_repair_card from 20261203160000_bodyshop_operational_stage_v2_authority.sql.

CREATE OR REPLACE FUNCTION public.trg_bodyshop_survey_bypass_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO public
AS $$
DECLARE
  v_rpc boolean := coalesce(current_setting('bodyshop.survey_admin_bypass', true), '0') = '1';
  v_app boolean := current_user IN ('authenticated', 'anon');
  v_msg constant text := 'Only the customer (in the customer app) or an admin (bypass button) can approve the approval copy.';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT v_rpc AND (NEW.customer_survey_bypassed_at IS NOT NULL OR NEW.customer_survey_bypassed_by IS NOT NULL
        OR NEW.customer_survey_bypassed_by_name IS NOT NULL OR NEW.customer_survey_bypass_reason IS NOT NULL) THEN
      RAISE EXCEPTION 'Only an admin can bypass the customer approval (use the bypass button).' USING ERRCODE = '42501';
    END IF;
    IF v_app AND NOT v_rpc AND (lower(coalesce(NEW.customer_survey_approval_status, '')) = 'approved'
        OR coalesce(NEW.doc_survey_approval, false)) THEN
      RAISE EXCEPTION '%', v_msg USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- approving straight from an app session (not through the customer's or the admin's RPC)
  IF v_app AND NOT v_rpc AND (
       (lower(coalesce(NEW.customer_survey_approval_status, '')) = 'approved'
        AND lower(coalesce(OLD.customer_survey_approval_status, '')) <> 'approved')
    OR (coalesce(NEW.doc_survey_approval, false) AND NOT coalesce(OLD.doc_survey_approval, false))
  ) THEN
    RAISE EXCEPTION '%', v_msg USING ERRCODE = '42501';
  END IF;

  -- the approval went back to pending / rejected (new copy, "Send to customer again"): the bypass no longer applies
  IF NOT v_rpc
     AND OLD.customer_survey_bypassed_at IS NOT NULL
     AND lower(coalesce(NEW.customer_survey_approval_status, '')) <> 'approved' THEN
    NEW.customer_survey_bypassed_at := NULL;
    NEW.customer_survey_bypassed_by := NULL;
    NEW.customer_survey_bypassed_by_name := NULL;
    NEW.customer_survey_bypass_reason := NULL;
    RETURN NEW;
  END IF;

  -- any other change to the bypass record (setting, changing or clearing it) only through the RPC
  IF NOT v_rpc AND (
       NEW.customer_survey_bypassed_at IS DISTINCT FROM OLD.customer_survey_bypassed_at
    OR NEW.customer_survey_bypassed_by IS DISTINCT FROM OLD.customer_survey_bypassed_by
    OR NEW.customer_survey_bypassed_by_name IS DISTINCT FROM OLD.customer_survey_bypassed_by_name
    OR NEW.customer_survey_bypass_reason IS DISTINCT FROM OLD.customer_survey_bypass_reason
  ) THEN
    RAISE EXCEPTION 'Only an admin can bypass the customer approval (use the bypass button).' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.customer_get_repair_card(p_session_token text, p_reg_number text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_sess record;
  v_reg text;
  v_regs text[];
  v_row jsonb;
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_effective integer;
  v_display integer;
  v_op integer;
BEGIN
  SELECT * INTO v_sess FROM public.customer_require_session(p_session_token);
  v_regs := public.customer_my_reg_keys(v_sess.phone);
  IF p_reg_number IS NOT NULL AND btrim(p_reg_number) <> '' THEN
    v_reg := public.customer_assert_reg(p_session_token, p_reg_number);
  END IF;

  SELECT b.* INTO v_card
  FROM public.bodyshop_repair_cards b
  WHERE public.customer_norm_reg(b.reg_number) = ANY(v_regs)
    AND (v_reg IS NULL OR public.customer_norm_reg(b.reg_number) = v_reg)
  ORDER BY b.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN RETURN NULL; END IF;

  v_effective := public.customer_bodyshop_effective_stage(v_card);
  v_op := COALESCE(NULLIF(v_card.operational_stage, 0), v_effective);

  SELECT COALESCE(max(p.stage_no) FILTER (WHERE p.is_pending), v_op)
  INTO v_display
  FROM public.bodyshop_stage_worklist_projection p
  WHERE p.repair_card_id = v_card.id;

  SELECT
    (to_jsonb(b) - 'sa_employee_code' - 'created_by'
      - 'customer_survey_bypass_reason' - 'customer_survey_bypassed_by' - 'customer_survey_bypassed_by_name')
    || jsonb_build_object(
      'operational_stage', v_op,
      'customer_effective_stage', v_effective,
      'customer_effective_stage_name', public.customer_bodyshop_stage_label(v_effective),
      'customer_display_stage', COALESCE(v_display, v_op),
      'customer_display_stage_name', public.customer_bodyshop_stage_label(COALESCE(v_display, v_op)),
      'pending_worklist_stages',
      COALESCE(
        (
          SELECT jsonb_agg(p.stage_no ORDER BY p.stage_no)
          FROM public.bodyshop_stage_worklist_projection p
          WHERE p.repair_card_id = b.id AND p.is_pending = true
        ),
        '[]'::jsonb
      ),
      'worklist_stages',
      COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'stage_no', p.stage_no,
              'is_done', p.is_done,
              'is_pending', p.is_pending,
              'is_ready', p.is_ready
            )
            ORDER BY p.stage_no
          )
          FROM public.bodyshop_stage_worklist_projection p
          WHERE p.repair_card_id = b.id
        ),
        '[]'::jsonb
      ),
      'estimate_document',
      (
        SELECT jsonb_build_object(
          'doc_key', d.doc_key,
          'file_name', d.file_name,
          'content_type', d.content_type,
          'drive_url', NULLIF(btrim(COALESCE(d.drive_url, '')), ''),
          'drive_file_id', NULLIF(btrim(COALESCE(d.drive_file_id, '')), ''),
          'storage_bucket', COALESCE(NULLIF(btrim(d.storage_bucket), ''), 'autodoc'),
          'storage_path', d.storage_path,
          'uploaded_at', d.uploaded_at,
          'uploaded_by', d.uploaded_by
        )
        FROM public.bodyshop_repair_card_documents d
        WHERE d.repair_card_id = b.id AND d.doc_key = 'doc_estimate'
        ORDER BY d.uploaded_at DESC NULLS LAST, d.id DESC
        LIMIT 1
      ),
      'job_card_document',
      (
        SELECT jsonb_build_object(
          'doc_key', d.doc_key,
          'file_name', d.file_name,
          'content_type', d.content_type,
          'drive_url', NULLIF(btrim(COALESCE(d.drive_url, '')), ''),
          'drive_file_id', NULLIF(btrim(COALESCE(d.drive_file_id, '')), ''),
          'storage_bucket', COALESCE(NULLIF(btrim(d.storage_bucket), ''), 'autodoc'),
          'storage_path', d.storage_path,
          'uploaded_at', d.uploaded_at,
          'uploaded_by', d.uploaded_by
        )
        FROM public.bodyshop_repair_card_documents d
        WHERE d.repair_card_id = b.id AND d.doc_key = 'doc_job_card'
        ORDER BY d.uploaded_at DESC NULLS LAST, d.id DESC
        LIMIT 1
      ),
      'uploaded_documents',
      COALESCE(
        (
          SELECT jsonb_agg(
            JSONB_BUILD_OBJECT(
              'doc_key', doc.doc_key,
              'file_name', doc.file_name,
              'uploaded_at', doc.uploaded_at
            )
            ORDER BY doc.doc_key
          )
          FROM public.bodyshop_repair_card_documents doc
          WHERE doc.repair_card_id = b.id
        ),
        '[]'::jsonb
      ),
      'intake_photo_count',
      (
        SELECT count(*)::int
        FROM public.bodyshop_intake_vehicle_photos p
        WHERE p.repair_card_id = b.id
           OR (b.reception_entry_id IS NOT NULL AND p.reception_entry_id = b.reception_entry_id)
      ),
      'settlement',
      (
        SELECT jsonb_build_object(
          'invoice_number', s.invoice_number,
          'invoice_date', s.invoice_date,
          'invoice_amount', s.invoice_amount,
          'do_amount', s.do_amount,
          'insurance_due_amount', s.insurance_due_amount,
          'customer_diff_amount', s.customer_diff_amount,
          'customer_remaining_amount', s.customer_remaining_amount,
          'do_payment_status', s.do_payment_status,
          'derived_payment_status', s.derived_payment_status
        )
        FROM public.bodyshop_settlements s
        WHERE s.repair_card_id = b.id
        LIMIT 1
      )
    )
  INTO v_row
  FROM public.bodyshop_repair_cards b
  WHERE b.id = v_card.id;

  RETURN v_row;
END;
$function$;
