-- Allow service_role and postgres maintenance calls for OEM complaint import.

CREATE OR REPLACE FUNCTION public.apply_tata_oem_complaint_import(
  p_upload_session_id uuid,
  p_file_name text,
  p_sheet_name text,
  p_uploaded_by_email text,
  p_rows jsonb,
  p_file_hash text DEFAULT NULL::text,
  p_skipped_blank_rows integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_inserted integer := 0;
  v_updated integer := 0;
  v_invalid_reg integer := 0;
  v_row_count integer := 0;
  v_role text;
BEGIN
  v_role := coalesce(auth.jwt() ->> 'role', current_setting('role', true), '');

  IF NOT (
    public.is_admin()
    OR public.has_module_modify('job_cards'::text)
    OR v_role = 'service_role'
    OR current_user IN ('postgres', 'supabase_admin')
  ) THEN
    RAISE EXCEPTION 'Permission denied for Tata OEM complaint import';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'p_rows must be a JSON array';
  END IF;

  v_row_count := coalesce(jsonb_array_length(p_rows), 0);

  INSERT INTO public.tata_oem_complaint_uploads (
    upload_session_id,
    uploaded_by_email,
    file_name,
    sheet_name,
    row_count,
    inserted_count,
    updated_count,
    skipped_count,
    invalid_reg_count,
    file_hash
  ) VALUES (
    p_upload_session_id,
    nullif(btrim(p_uploaded_by_email), ''),
    nullif(btrim(p_file_name), ''),
    nullif(btrim(p_sheet_name), ''),
    v_row_count,
    0,
    0,
    coalesce(p_skipped_blank_rows, 0),
    0,
    nullif(btrim(p_file_hash), '')
  )
  ON CONFLICT (upload_session_id) DO UPDATE SET
    file_name = excluded.file_name,
    sheet_name = excluded.sheet_name,
    row_count = excluded.row_count,
    skipped_count = excluded.skipped_count,
    file_hash = coalesce(excluded.file_hash, public.tata_oem_complaint_uploads.file_hash);

  IF v_row_count = 0 THEN
    RETURN jsonb_build_object(
      'upload_session_id', p_upload_session_id,
      'inserted_count', 0,
      'updated_count', 0,
      'invalid_reg_count', 0,
      'row_count', 0
    );
  END IF;

  WITH staged AS (
    SELECT
      nullif(btrim(r.complaint_ref_no), '') AS complaint_ref_no,
      nullif(btrim(r.registration_raw), '') AS registration_raw,
      coalesce(
        nullif(btrim(r.registration_key), ''),
        public.normalize_registration_key(r.registration_raw)
      ) AS registration_key,
      nullif(btrim(r.chassis_raw), '') AS chassis_raw,
      coalesce(
        nullif(btrim(r.chassis_key), ''),
        public.normalize_chassis_key(r.chassis_raw)
      ) AS chassis_key,
      nullif(btrim(r.status), '') AS status,
      nullif(btrim(r.sub_status), '') AS sub_status,
      nullif(btrim(r.primary_complaint_area), '') AS primary_complaint_area,
      nullif(btrim(r.sub_area), '') AS sub_area,
      nullif(btrim(r.problem_area), '') AS problem_area,
      r.complaint_at::timestamptz AS complaint_at,
      r.closed_at::timestamptz AS closed_at,
      nullif(btrim(r.handling_dealer), '') AS handling_dealer,
      nullif(btrim(r.employee), '') AS employee,
      nullif(btrim(r.mode), '') AS mode,
      nullif(btrim(r.complaint_type), '') AS complaint_type,
      nullif(btrim(r.complaint_description), '') AS complaint_description,
      nullif(btrim(r.action_taken), '') AS action_taken,
      nullif(btrim(r.resolution_comments), '') AS resolution_comments,
      nullif(btrim(r.product_line), '') AS product_line,
      coalesce(r.is_service_request, public.oem_complaint_is_service_request(r.primary_complaint_area)) AS is_service_request,
      public.oem_complaint_status_openness(r.status) AS status_openness,
      r.source_row_number,
      nullif(btrim(r.source_file_name), '') AS source_file_name,
      coalesce(r.source_payload, '{}'::jsonb) AS source_payload
    FROM jsonb_to_recordset(p_rows) AS r(
      complaint_ref_no text,
      registration_raw text,
      registration_key text,
      chassis_raw text,
      chassis_key text,
      status text,
      sub_status text,
      primary_complaint_area text,
      sub_area text,
      problem_area text,
      complaint_at text,
      closed_at text,
      handling_dealer text,
      employee text,
      mode text,
      complaint_type text,
      complaint_description text,
      action_taken text,
      resolution_comments text,
      product_line text,
      is_service_request boolean,
      source_row_number integer,
      source_file_name text,
      source_payload jsonb
    )
    WHERE nullif(btrim(r.complaint_ref_no), '') IS NOT NULL
  ),
  upserted AS (
    INSERT INTO public.tata_oem_complaint_history (
      complaint_ref_no,
      registration_raw,
      registration_key,
      chassis_raw,
      chassis_key,
      status,
      sub_status,
      primary_complaint_area,
      sub_area,
      problem_area,
      complaint_at,
      closed_at,
      handling_dealer,
      employee,
      mode,
      complaint_type,
      complaint_description,
      action_taken,
      resolution_comments,
      product_line,
      is_service_request,
      status_openness,
      source_row_number,
      source_file_name,
      source_payload,
      last_seen_at,
      last_upload_session_id
    )
    SELECT
      s.complaint_ref_no,
      s.registration_raw,
      s.registration_key,
      s.chassis_raw,
      s.chassis_key,
      s.status,
      s.sub_status,
      s.primary_complaint_area,
      s.sub_area,
      s.problem_area,
      s.complaint_at,
      s.closed_at,
      s.handling_dealer,
      s.employee,
      s.mode,
      s.complaint_type,
      s.complaint_description,
      s.action_taken,
      s.resolution_comments,
      s.product_line,
      s.is_service_request,
      s.status_openness,
      s.source_row_number,
      s.source_file_name,
      s.source_payload,
      now(),
      p_upload_session_id
    FROM staged s
    ON CONFLICT (complaint_ref_no) DO UPDATE SET
      registration_raw = excluded.registration_raw,
      registration_key = coalesce(excluded.registration_key, public.tata_oem_complaint_history.registration_key),
      chassis_raw = excluded.chassis_raw,
      chassis_key = coalesce(excluded.chassis_key, public.tata_oem_complaint_history.chassis_key),
      status = CASE
        WHEN public.oem_complaint_status_openness(excluded.status)
          >= public.tata_oem_complaint_history.status_openness
          OR coalesce(excluded.closed_at, excluded.complaint_at, '-infinity'::timestamptz)
            >= coalesce(public.tata_oem_complaint_history.closed_at, public.tata_oem_complaint_history.complaint_at, '-infinity'::timestamptz)
        THEN excluded.status
        ELSE public.tata_oem_complaint_history.status
      END,
      sub_status = CASE
        WHEN public.oem_complaint_status_openness(excluded.status)
          >= public.tata_oem_complaint_history.status_openness
          OR coalesce(excluded.closed_at, excluded.complaint_at, '-infinity'::timestamptz)
            >= coalesce(public.tata_oem_complaint_history.closed_at, public.tata_oem_complaint_history.complaint_at, '-infinity'::timestamptz)
        THEN excluded.sub_status
        ELSE public.tata_oem_complaint_history.sub_status
      END,
      primary_complaint_area = excluded.primary_complaint_area,
      sub_area = excluded.sub_area,
      problem_area = excluded.problem_area,
      complaint_at = coalesce(excluded.complaint_at, public.tata_oem_complaint_history.complaint_at),
      closed_at = coalesce(excluded.closed_at, public.tata_oem_complaint_history.closed_at),
      handling_dealer = excluded.handling_dealer,
      employee = excluded.employee,
      mode = excluded.mode,
      complaint_type = excluded.complaint_type,
      complaint_description = excluded.complaint_description,
      action_taken = excluded.action_taken,
      resolution_comments = excluded.resolution_comments,
      product_line = excluded.product_line,
      is_service_request = excluded.is_service_request,
      status_openness = greatest(
        public.tata_oem_complaint_history.status_openness,
        public.oem_complaint_status_openness(excluded.status)
      ),
      source_row_number = excluded.source_row_number,
      source_file_name = excluded.source_file_name,
      source_payload = excluded.source_payload,
      last_seen_at = now(),
      last_upload_session_id = p_upload_session_id,
      updated_at = now()
    RETURNING (xmax = 0) AS inserted
  )
  SELECT
    count(*) FILTER (WHERE inserted),
    count(*) FILTER (WHERE NOT inserted)
  INTO v_inserted, v_updated
  FROM upserted;

  SELECT count(*)::integer
  INTO v_invalid_reg
  FROM jsonb_to_recordset(p_rows) AS r(
    complaint_ref_no text,
    registration_key text,
    registration_raw text
  )
  WHERE nullif(btrim(r.complaint_ref_no), '') IS NOT NULL
    AND public.normalize_registration_key(coalesce(r.registration_key, r.registration_raw)) IS NULL;

  UPDATE public.tata_oem_complaint_uploads u
  SET
    inserted_count = v_inserted,
    updated_count = v_updated,
    invalid_reg_count = v_invalid_reg
  WHERE u.upload_session_id = p_upload_session_id;

  RETURN jsonb_build_object(
    'upload_session_id', p_upload_session_id,
    'inserted_count', v_inserted,
    'updated_count', v_updated,
    'invalid_reg_count', v_invalid_reg,
    'row_count', v_row_count,
    'skipped_blank_rows', coalesce(p_skipped_blank_rows, 0)
  );
END;
$$;