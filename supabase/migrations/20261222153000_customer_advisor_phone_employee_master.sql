-- Customer Call advisor: expose SA mobile from employee_master on visit payloads.
-- Fixes workshop fallback (9116667274) when advisor is not in the hardcoded client map.

CREATE OR REPLACE FUNCTION public.customer_employee_phone10(p_employee_code text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $$
  SELECT NULLIF(
    public.customer_last10_digits(
      (
        SELECT e.mobile_no
        FROM public.employee_master e
        WHERE upper(btrim(coalesce(e.employee_code, ''))) = upper(btrim(coalesce(p_employee_code, '')))
          AND coalesce(e.is_active, true)
        LIMIT 1
      )
    ),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION public.customer_enrich_job_sa_phone(p_job jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $$
DECLARE
  v_code text;
  v_phone text;
BEGIN
  IF p_job IS NULL OR jsonb_typeof(p_job) <> 'object' THEN
    RETURN p_job;
  END IF;
  IF coalesce(btrim(p_job->>'sa_phone'), '') <> '' THEN
    RETURN p_job;
  END IF;
  IF coalesce(p_job->>'source', '') = 'bodyshop' THEN
    SELECT b.sa_employee_code INTO v_code
    FROM public.bodyshop_repair_cards b
    WHERE b.id = (p_job->>'id')::bigint;
  ELSIF coalesce(p_job->>'source', '') = 'reception' THEN
    SELECT s.sa_employee_code INTO v_code
    FROM public.service_reception_entries s
    WHERE s.id = (p_job->>'id')::bigint;
  END IF;
  v_phone := public.customer_employee_phone10(v_code);
  IF v_phone IS NULL THEN
    RETURN p_job;
  END IF;
  RETURN p_job || jsonb_build_object('sa_phone', v_phone);
END;
$$;


CREATE OR REPLACE FUNCTION public.customer_get_active_job(p_session_token text, p_reg_number text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
SET row_security TO 'off'
AS $$
DECLARE
  v_sess record;
  v_reg text;
  v_regs text[];
  v_job jsonb;
  v_vehicle jsonb;
  v_vehicles jsonb;
  v_card public.bodyshop_repair_cards%rowtype;
BEGIN
  SELECT * INTO v_sess FROM public.customer_require_session(p_session_token);
  -- One vehicle lookup. my_reg_keys and assert_reg each scanned the same phone again.
  v_vehicles := public.customer_collect_vehicles(v_sess.phone);
  SELECT coalesce(array_agg(v->>'reg_key'), '{}'::text[])
  INTO v_regs
  FROM jsonb_array_elements(v_vehicles) v
  WHERE coalesce(v->>'reg_key', '') <> '';

  IF p_reg_number IS NOT NULL AND btrim(p_reg_number) <> '' THEN
    v_reg := public.customer_norm_reg(p_reg_number);
    IF v_reg IS NULL OR NOT (v_reg = ANY (v_regs)) THEN
      RAISE EXCEPTION 'Vehicle not found for this session.';
    END IF;
  END IF;

  -- 1. Active bodyshop repair card wins over any reception row.
  SELECT b.*
  INTO v_card
  FROM public.bodyshop_repair_cards b
  WHERE public.customer_norm_reg(b.reg_number) = ANY (v_regs)
    AND (v_reg IS NULL OR public.customer_norm_reg(b.reg_number) = v_reg)
    AND COALESCE(b.overall_status, '') = 'active'
    AND b.delivered_at IS NULL
  ORDER BY b.updated_at DESC NULLS LAST, b.id DESC
  LIMIT 1;

  IF FOUND THEN
    v_job := jsonb_build_object(
      'id', v_card.id,
      'source', 'bodyshop',
      'reg_number', v_card.reg_number,
      'reg_key', public.customer_norm_reg(v_card.reg_number),
      'model', NULL,
      'owner_name', v_card.customer_name,
      'owner_phone', v_card.customer_phone,
      'service_type', 'Accident',
      'sa_name', v_card.sa_name,
      'sa_display_name', v_card.sa_name,
      'jc_number', v_card.job_card_no,
      'branch', v_card.branch,
      'created_at', v_card.created_at,
      'invoice_done_at', v_card.delivered_at,
      'km_reading', NULL,
      'remark', v_card.overall_status,
      'status', 'in_service',
      'customer_name', v_card.customer_name,
      'claim_intimation_no', v_card.claim_intimation_no,
      'insurance_company', v_card.insurance_company,
      'insurance_policy_no', v_card.insurance_policy_no,
      'surveyor_name', v_card.surveyor_name,
      'surveyor_contact', v_card.surveyor_contact,
      'estimated_amount', v_card.estimated_amount
    );
  ELSE
    -- 2. Open reception: accident/bodyshop before any other service type.
    SELECT jsonb_build_object(
      'id', s.id,
      'source', 'reception',
      'reg_number', s.reg_number,
      'reg_key', public.customer_norm_reg(s.reg_number),
      'model', s.model,
      'owner_name', s.owner_name,
      'owner_phone', s.owner_phone,
      'service_type', s.service_type,
      'sa_name', s.sa_name,
      'sa_display_name', s.sa_display_name,
      'jc_number', s.jc_number,
      'branch', s.branch,
      'created_at', s.created_at,
      'invoice_done_at', s.invoice_done_at,
      'km_reading', s.km_reading,
      'remark', s.remark,
      'estimate_storage_path', s.estimate_storage_path,
      'estimate_drive_url', s.estimate_drive_url,
      'invoice_storage_path', s.invoice_storage_path,
      'invoice_drive_url', s.invoice_drive_url,
      'status', 'in_service'
    )
    INTO v_job
    FROM public.service_reception_entries s
    WHERE public.customer_norm_reg(s.reg_number) = ANY (v_regs)
      AND (v_reg IS NULL OR public.customer_norm_reg(s.reg_number) = v_reg)
      AND s.invoice_done_at IS NULL
    ORDER BY public.customer_service_is_bodyshop(s.service_type) DESC, s.created_at DESC
    LIMIT 1;

    -- 3. Nothing open. Mechanical only if a non-accident reception entry exists.
    --    Otherwise stay on the bodyshop card (default for this workshop).
    IF v_job IS NULL THEN
      SELECT jsonb_build_object(
        'id', s.id,
        'source', 'reception',
        'reg_number', s.reg_number,
        'reg_key', public.customer_norm_reg(s.reg_number),
        'model', s.model,
        'owner_name', s.owner_name,
        'owner_phone', s.owner_phone,
        'service_type', s.service_type,
        'sa_name', s.sa_name,
        'sa_display_name', s.sa_display_name,
        'jc_number', s.jc_number,
        'branch', s.branch,
        'created_at', s.created_at,
        'invoice_done_at', s.invoice_done_at,
        'km_reading', s.km_reading,
        'remark', s.remark,
        'estimate_storage_path', s.estimate_storage_path,
        'estimate_drive_url', s.estimate_drive_url,
        'invoice_storage_path', s.invoice_storage_path,
        'invoice_drive_url', s.invoice_drive_url,
        'status', CASE WHEN s.invoice_done_at IS NULL THEN 'in_service' ELSE 'delivered' END
      )
      INTO v_job
      FROM public.service_reception_entries s
      WHERE public.customer_norm_reg(s.reg_number) = ANY (v_regs)
        AND (v_reg IS NULL OR public.customer_norm_reg(s.reg_number) = v_reg)
        AND NOT public.customer_service_is_bodyshop(s.service_type)
      ORDER BY (s.invoice_done_at IS NULL) DESC, s.created_at DESC
      LIMIT 1;
    END IF;

    IF v_job IS NULL THEN
      SELECT jsonb_build_object(
        'id', b.id,
        'source', 'bodyshop',
        'reg_number', b.reg_number,
        'reg_key', public.customer_norm_reg(b.reg_number),
        'model', NULL,
        'owner_name', b.customer_name,
        'owner_phone', b.customer_phone,
        'service_type', 'Body & Paint',
        'sa_name', b.sa_name,
        'sa_display_name', b.sa_name,
        'jc_number', b.job_card_no,
        'branch', b.branch,
        'created_at', b.created_at,
        'invoice_done_at', b.delivered_at,
        'km_reading', NULL,
        'remark', b.overall_status,
        'status', CASE
          WHEN COALESCE(b.overall_status, '') IN ('delivered', 'closed') OR b.delivered_at IS NOT NULL
            THEN 'delivered'
          ELSE 'in_service'
        END,
        'customer_name', b.customer_name,
        'claim_intimation_no', b.claim_intimation_no,
        'insurance_company', b.insurance_company,
        'insurance_policy_no', b.insurance_policy_no,
        'surveyor_name', b.surveyor_name,
        'surveyor_contact', b.surveyor_contact,
        'estimated_amount', b.estimated_amount
      )
      INTO v_job
      FROM public.bodyshop_repair_cards b
      WHERE public.customer_norm_reg(b.reg_number) = ANY (v_regs)
        AND (v_reg IS NULL OR public.customer_norm_reg(b.reg_number) = v_reg)
      ORDER BY (COALESCE(b.overall_status, '') = 'active') DESC, b.updated_at DESC NULLS LAST, b.id DESC
      LIMIT 1;
    END IF;

    IF v_job IS NULL THEN
      SELECT jsonb_build_object(
        'id', s.id,
        'source', 'reception',
        'reg_number', s.reg_number,
        'reg_key', public.customer_norm_reg(s.reg_number),
        'model', s.model,
        'owner_name', s.owner_name,
        'owner_phone', s.owner_phone,
        'service_type', s.service_type,
        'sa_name', s.sa_name,
        'sa_display_name', s.sa_display_name,
        'jc_number', s.jc_number,
        'branch', s.branch,
        'created_at', s.created_at,
        'invoice_done_at', s.invoice_done_at,
        'km_reading', s.km_reading,
        'remark', s.remark,
        'estimate_storage_path', s.estimate_storage_path,
        'estimate_drive_url', s.estimate_drive_url,
        'invoice_storage_path', s.invoice_storage_path,
        'invoice_drive_url', s.invoice_drive_url,
        'status', CASE WHEN s.invoice_done_at IS NULL THEN 'in_service' ELSE 'delivered' END
      )
      INTO v_job
      FROM public.service_reception_entries s
      WHERE public.customer_norm_reg(s.reg_number) = ANY (v_regs)
        AND (v_reg IS NULL OR public.customer_norm_reg(s.reg_number) = v_reg)
      ORDER BY (s.invoice_done_at IS NULL) DESC, s.created_at DESC
      LIMIT 1;
    END IF;
  END IF;

  SELECT v
  INTO v_vehicle
  FROM jsonb_array_elements(v_vehicles) v
  WHERE v_reg IS NULL OR v->>'reg_key' = v_reg
  LIMIT 1;

  RETURN jsonb_build_object(
    'phone', v_sess.phone,
    'vehicle', v_vehicle,
    'job', public.customer_enrich_job_sa_phone(v_job),
    'visit_kind', public.customer_resolve_visit_kind(v_job)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.customer_get_visit_context(p_session_token text, p_reg_number text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
SET row_security TO 'off'
AS $$
DECLARE
  v_base jsonb;
  v_kind text;
  v_reg text;
  v_card jsonb;
BEGIN
  IF p_reg_number IS NULL OR btrim(p_reg_number) = '' THEN
    RAISE EXCEPTION 'reg_number required';
  END IF;

  v_base := public.customer_get_active_job(p_session_token, p_reg_number);
  v_kind := COALESCE(v_base->>'visit_kind', public.customer_resolve_visit_kind(v_base->'job'));
  v_reg := public.customer_norm_reg(p_reg_number);

  -- Card columns only. Documents and stage worklist stay on customer_get_repair_card
  -- so claim / insurance / surveyor are not blocked on those joins.
  SELECT (to_jsonb(b) - 'sa_employee_code' - 'created_by')
         || jsonb_build_object('sa_phone', public.customer_employee_phone10(b.sa_employee_code))
  INTO v_card
  FROM public.bodyshop_repair_cards b
  WHERE public.customer_norm_reg(b.reg_number) = v_reg
  ORDER BY
    (COALESCE(b.overall_status, '') = 'active' AND b.delivered_at IS NULL) DESC,
    b.updated_at DESC NULLS LAST,
    b.id DESC
  LIMIT 1;

  -- Bodyshop first. Mechanical case is loaded only when the active job is a non-accident reception.
  IF v_kind = 'bodyshop'
     OR COALESCE(v_base->'job'->>'source', '') = 'bodyshop'
     OR public.customer_service_is_bodyshop(v_base->'job'->>'service_type')
     OR (
       v_card IS NOT NULL
       AND COALESCE(v_card->>'overall_status', '') = 'active'
       AND v_card->>'delivered_at' IS NULL
       AND v_kind IS DISTINCT FROM 'mechanical'
     )
  THEN
    IF v_card IS NOT NULL AND jsonb_typeof(v_base->'job') = 'object' THEN
      v_base := jsonb_set(
        v_base,
        '{job}',
        (v_base->'job') || jsonb_strip_nulls(jsonb_build_object(
          'claim_intimation_no', v_card->'claim_intimation_no',
          'insurance_company', v_card->'insurance_company',
          'insurance_policy_no', v_card->'insurance_policy_no',
          'surveyor_name', v_card->'surveyor_name',
          'surveyor_contact', v_card->'surveyor_contact',
          'estimated_amount', v_card->'estimated_amount',
          'customer_name', v_card->'customer_name',
          'owner_name', COALESCE(NULLIF(v_base->'job'->>'owner_name', ''), v_card->>'customer_name')
        ))
      );
    END IF;
    RETURN v_base || jsonb_build_object(
      'visit_kind', 'bodyshop',
      'mechanical_case', NULL,
      'repair_card', v_card
    );
  ELSIF v_kind = 'mechanical' THEN
    RETURN v_base || jsonb_build_object(
      'visit_kind', 'mechanical',
      'mechanical_case', public.customer_get_mechanical_case(p_session_token, p_reg_number),
      'repair_card', NULL
    );
  END IF;

  RETURN v_base || jsonb_build_object(
    'visit_kind', COALESCE(v_kind, 'other'),
    'mechanical_case', NULL,
    'repair_card', NULL
  );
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

  IF v_row IS NOT NULL THEN
    v_row := v_row || jsonb_build_object(
      'sa_phone', public.customer_employee_phone10(v_card.sa_employee_code)
    );
  END IF;
  RETURN v_row;
END;
$function$;
