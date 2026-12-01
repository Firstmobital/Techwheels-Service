-- Tata Motors OEM complaint / SR history: import + reception lookup (lifetime upsert by Complaint Ref No).

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.normalize_registration_key(p_reg text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT NULLIF(upper(regexp_replace(btrim(coalesce(p_reg, '')), '[^A-Z0-9]', '', 'g')), '');
$$;

COMMENT ON FUNCTION public.normalize_registration_key(text) IS
  'Compact VRN lookup key: trim, uppercase, strip non-alphanumeric.';

CREATE OR REPLACE FUNCTION public.normalize_chassis_key(p_chassis text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT NULLIF(upper(regexp_replace(btrim(coalesce(p_chassis, '')), '[^A-Z0-9]', '', 'g')), '');
$$;

CREATE OR REPLACE FUNCTION public.oem_complaint_is_service_request(p_primary_area text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT coalesce(btrim(p_primary_area), '') = 'PV - Service Request';
$$;

CREATE OR REPLACE FUNCTION public.oem_complaint_status_openness(p_status text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE lower(btrim(coalesce(p_status, '')))
    WHEN 'open' THEN 100
    WHEN 'pre-closure' THEN 80
    WHEN 'closed - dissatisfaction' THEN 70
    ELSE 10
  END;
$$;

CREATE OR REPLACE FUNCTION public.oem_complaint_indicator_tier(
  p_total_count integer,
  p_open_non_sr integer,
  p_pre_or_dissat_non_sr integer
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN coalesce(p_total_count, 0) <= 0 THEN 0
    WHEN coalesce(p_open_non_sr, 0) > 0 THEN 3
    WHEN coalesce(p_pre_or_dissat_non_sr, 0) > 0 THEN 2
    ELSE 1
  END;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.tata_oem_complaint_uploads (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  upload_session_id uuid NOT NULL UNIQUE,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  uploaded_by_email text,
  file_name text,
  sheet_name text,
  row_count integer NOT NULL DEFAULT 0,
  inserted_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  invalid_reg_count integer NOT NULL DEFAULT 0,
  file_hash text
);

COMMENT ON TABLE public.tata_oem_complaint_uploads IS
  'One row per Tata OEM complaint Excel import on /import.';

CREATE TABLE public.tata_oem_complaint_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  complaint_ref_no text NOT NULL,
  registration_raw text,
  registration_key text,
  chassis_raw text,
  chassis_key text,
  status text,
  sub_status text,
  primary_complaint_area text,
  sub_area text,
  problem_area text,
  complaint_at timestamptz,
  closed_at timestamptz,
  handling_dealer text,
  employee text,
  mode text,
  complaint_type text,
  complaint_description text,
  action_taken text,
  resolution_comments text,
  product_line text,
  is_service_request boolean NOT NULL DEFAULT false,
  status_openness integer NOT NULL DEFAULT 10,
  source_row_number integer,
  source_file_name text,
  source_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_imported_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_upload_session_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tata_oem_complaint_history_ref_key UNIQUE (complaint_ref_no)
);

COMMENT ON TABLE public.tata_oem_complaint_history IS
  'Lifetime Tata Motors OEM complaint and service-request history keyed by Complaint Ref No.';

CREATE INDEX idx_tata_oem_complaint_reg_key
  ON public.tata_oem_complaint_history (registration_key)
  WHERE registration_key IS NOT NULL;

CREATE INDEX idx_tata_oem_complaint_reg_complaint_at
  ON public.tata_oem_complaint_history (registration_key, complaint_at DESC NULLS LAST)
  WHERE registration_key IS NOT NULL;

CREATE INDEX idx_tata_oem_complaint_chassis_key
  ON public.tata_oem_complaint_history (chassis_key)
  WHERE chassis_key IS NOT NULL;

CREATE TRIGGER trg_tata_oem_complaint_history_updated_at
  BEFORE UPDATE ON public.tata_oem_complaint_history
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.tata_oem_complaint_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tata_oem_complaint_uploads ENABLE ROW LEVEL SECURITY;

CREATE POLICY tata_oem_complaint_history_admin_all
  ON public.tata_oem_complaint_history
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY tata_oem_complaint_history_select_rbac
  ON public.tata_oem_complaint_history
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR public.has_module_view('job_cards'::text)
    OR public.has_module_view('reception'::text)
    OR public.has_module_view('service_advisor'::text)
  );

CREATE POLICY tata_oem_complaint_uploads_admin_all
  ON public.tata_oem_complaint_uploads
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY tata_oem_complaint_uploads_select_rbac
  ON public.tata_oem_complaint_uploads
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR public.has_module_view('job_cards'::text)
  );

-- ---------------------------------------------------------------------------
-- Import RPC
-- ---------------------------------------------------------------------------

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
BEGIN
  IF NOT (public.is_admin() OR public.has_module_modify('job_cards'::text)) THEN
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

COMMENT ON FUNCTION public.apply_tata_oem_complaint_import(uuid, text, text, text, jsonb, text, integer) IS
  'Upsert Tata OEM complaint rows by Complaint Ref No; records upload metadata.';

-- ---------------------------------------------------------------------------
-- Lookup helpers (registration + optional chassis fallback)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.lookup_oem_complaints_for_registration_key(p_reg text)
RETURNS SETOF public.tata_oem_complaint_history
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_key text;
BEGIN
  IF NOT (
    public.is_admin()
    OR public.has_module_view('reception'::text)
    OR public.has_module_view('service_advisor'::text)
    OR public.has_module_view('job_cards'::text)
  ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;

  v_key := public.normalize_registration_key(p_reg);
  IF v_key IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT h.*
  FROM public.tata_oem_complaint_history h
  WHERE h.registration_key = v_key
  ORDER BY h.complaint_at DESC NULLS LAST, h.id DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.summarize_oem_complaints_for_key(p_reg_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'total_count', count(*)::integer,
    'service_request_count', count(*) FILTER (WHERE is_service_request)::integer,
    'open_count', count(*) FILTER (WHERE NOT is_service_request AND lower(coalesce(status, '')) = 'open')::integer,
    'pre_or_dissat_count', count(*) FILTER (
      WHERE NOT is_service_request
        AND lower(coalesce(status, '')) IN ('pre-closure', 'closed - dissatisfaction')
    )::integer,
    'indicator_tier', public.oem_complaint_indicator_tier(
      count(*)::integer,
      count(*) FILTER (WHERE NOT is_service_request AND lower(coalesce(status, '')) = 'open')::integer,
      count(*) FILTER (
        WHERE NOT is_service_request
          AND lower(coalesce(status, '')) IN ('pre-closure', 'closed - dissatisfaction')
      )::integer
    )
  )
  FROM public.tata_oem_complaint_history h
  WHERE p_reg_key IS NOT NULL
    AND h.registration_key = p_reg_key;
$$;

CREATE OR REPLACE FUNCTION public.get_reception_oem_complaint_context(p_reg_number text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_key text;
  v_summary jsonb;
BEGIN
  IF NOT (
    public.is_admin()
    OR public.has_module_view('reception'::text)
    OR public.has_module_view('service_advisor'::text)
    OR public.has_module_view('job_cards'::text)
  ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;

  v_key := public.normalize_registration_key(p_reg_number);
  IF v_key IS NULL THEN
    RETURN jsonb_build_object(
      'has_oem_complaint_history', false,
      'registration_key', null
    );
  END IF;

  v_summary := public.summarize_oem_complaints_for_key(v_key);

  IF coalesce((v_summary->>'total_count')::integer, 0) <= 0 THEN
    RETURN jsonb_build_object(
      'has_oem_complaint_history', false,
      'registration_key', v_key
    );
  END IF;

  RETURN jsonb_build_object(
    'has_oem_complaint_history', true,
    'registration_key', v_key,
    'total_count', (v_summary->>'total_count')::integer,
    'service_request_count', (v_summary->>'service_request_count')::integer,
    'open_count', (v_summary->>'open_count')::integer,
    'pre_or_dissat_count', (v_summary->>'pre_or_dissat_count')::integer,
    'indicator_tier', (v_summary->>'indicator_tier')::integer
  );
END;
$$;

COMMENT ON FUNCTION public.get_reception_oem_complaint_context(text) IS
  'Reception/SA summary for Tata OEM complaint history by registration number.';

CREATE OR REPLACE FUNCTION public.list_oem_complaints_for_registration(
  p_reg_number text,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_key text;
  v_sensitive boolean;
  v_items jsonb := '[]'::jsonb;
BEGIN
  IF NOT (
    public.is_admin()
    OR public.has_module_view('reception'::text)
    OR public.has_module_view('service_advisor'::text)
    OR public.has_module_view('job_cards'::text)
  ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;

  v_key := public.normalize_registration_key(p_reg_number);
  IF v_key IS NULL THEN
    RETURN jsonb_build_object('items', '[]'::jsonb);
  END IF;

  v_sensitive := public.is_admin()
    OR public.has_module_view('complaints'::text)
    OR public.has_module_modify('complaints'::text);

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.complaint_at DESC NULLS LAST, x.id DESC), '[]'::jsonb)
  INTO v_items
  FROM (
    SELECT
      h.id,
      h.complaint_ref_no,
      h.complaint_at,
      h.closed_at,
      h.status,
      h.sub_status,
      h.primary_complaint_area,
      h.sub_area,
      h.problem_area,
      h.handling_dealer,
      h.employee,
      h.is_service_request,
      CASE WHEN v_sensitive THEN h.complaint_description ELSE NULL END AS complaint_description,
      CASE WHEN v_sensitive THEN h.action_taken ELSE NULL END AS action_taken,
      CASE WHEN v_sensitive THEN h.resolution_comments ELSE NULL END AS resolution_comments
    FROM public.tata_oem_complaint_history h
    WHERE h.registration_key = v_key
    ORDER BY h.complaint_at DESC NULLS LAST, h.id DESC
    LIMIT greatest(1, least(coalesce(p_limit, 50), 100))
  ) x;

  RETURN jsonb_build_object('items', v_items, 'include_sensitive', v_sensitive);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_oem_complaint_summaries_batch(p_reg_keys text[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_result jsonb := '{}'::jsonb;
  v_key text;
  v_summary jsonb;
BEGIN
  IF NOT (
    public.is_admin()
    OR public.has_module_view('service_advisor'::text)
    OR public.has_module_view('reception'::text)
  ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;

  IF p_reg_keys IS NULL OR array_length(p_reg_keys, 1) IS NULL THEN
    RETURN v_result;
  END IF;

  FOREACH v_key IN ARRAY p_reg_keys LOOP
    v_key := public.normalize_registration_key(v_key);
    CONTINUE WHEN v_key IS NULL;
    v_summary := public.summarize_oem_complaints_for_key(v_key);
    IF coalesce((v_summary->>'total_count')::integer, 0) > 0 THEN
      v_result := v_result || jsonb_build_object(
        v_key,
        v_summary || jsonb_build_object('has_oem_complaint_history', true)
      );
    END IF;
  END LOOP;

  RETURN v_result;
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants: authenticated only (no anon)
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.apply_tata_oem_complaint_import(uuid, text, text, text, jsonb, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_reception_oem_complaint_context(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_oem_complaints_for_registration(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_oem_complaint_summaries_batch(text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lookup_oem_complaints_for_registration_key(text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.apply_tata_oem_complaint_import(uuid, text, text, text, jsonb, text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_reception_oem_complaint_context(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_oem_complaints_for_registration(text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_oem_complaint_summaries_batch(text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_oem_complaints_for_registration_key(text) TO authenticated;

GRANT EXECUTE ON FUNCTION public.normalize_registration_key(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.summarize_oem_complaints_for_key(text) TO authenticated;