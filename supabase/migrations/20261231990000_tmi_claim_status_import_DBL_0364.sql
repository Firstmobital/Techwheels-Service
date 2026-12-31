-- DBL-0364 — TMI Portal Claim Status 15-day import, Car/Policy/Claim mismatch detection,
-- and audited manual correction on bodyshop_repair_cards.
--
-- Source format: TMI portal ClaimStatusView_*.csv / .xlsx (24 columns; backtick-prefixed
-- WorkshopCode, POLICY_NO, IC_CLAIM_NUMBER).
-- Reversible rollback: supabase/sql_checks/rollback/20261231990000_tmi_claim_status_import_rollback_DBL_0364.sql
-- Paired read-only checks: supabase/sql_checks/20261231990000_tmi_claim_status_import_checks_DBL_0364.sql

-- ---------------------------------------------------------------------------
-- 1. Permission & normalization helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.tmi_claim_status_can_view()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    public.is_admin()
    OR public.has_module_view('job_cards'::text)
    OR public.has_module_view('bodyshop_repair'::text)
    OR public.has_module_view('bodyshop_recovery'::text);
$$;

COMMENT ON FUNCTION public.tmi_claim_status_can_view() IS
  'DBL-0364: Admin or view access on job_cards, bodyshop_repair, or bodyshop_recovery may view TMI claim status data and mismatches.';

CREATE OR REPLACE FUNCTION public.tmi_claim_status_can_manage()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    public.is_admin()
    OR public.has_module_modify('job_cards'::text)
    OR public.has_module_modify('bodyshop_repair'::text)
    OR public.has_module_modify('bodyshop_recovery'::text);
$$;

COMMENT ON FUNCTION public.tmi_claim_status_can_manage() IS
  'DBL-0364: Admin or modify access on job_cards, bodyshop_repair, or bodyshop_recovery may upload TMI claim status files and manually correct repair card fields.';

CREATE OR REPLACE FUNCTION public.tmi_clean_token(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT nullif(
    btrim(
      regexp_replace(
        btrim(coalesce(p_value, '')),
        '^`+|`+$',
        '',
        'g'
      )
    ),
    ''
  );
$$;

COMMENT ON FUNCTION public.tmi_clean_token(text) IS
  'DBL-0364: Trim whitespace and strip leading/trailing Excel-escape backticks emitted by the TMI portal CSV.';

CREATE OR REPLACE FUNCTION public.tmi_normalize_policy_no(p_policy text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN public.tmi_clean_token(p_policy) IS NULL THEN NULL
    ELSE nullif(upper(regexp_replace(public.tmi_clean_token(p_policy), '[^0-9A-Za-z]', '', 'g')), '')
  END;
$$;

COMMENT ON FUNCTION public.tmi_normalize_policy_no(text) IS
  'DBL-0364: Compact uppercase alphanumeric key for comparing insurance policy numbers across TMI portal and bodyshop_repair_cards.';

CREATE OR REPLACE FUNCTION public.tmi_is_our_workshop(
  p_workshop_code text,
  p_workshop_name text DEFAULT NULL::text
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH cleaned AS (
    SELECT
      upper(coalesce(public.tmi_clean_token(p_workshop_code), '')) AS code_u,
      upper(coalesce(btrim(p_workshop_name), '')) AS name_u
  ),
  configured_codes AS (
    SELECT DISTINCT upper(btrim(v ->> 'workshop')) AS code_u
    FROM public.bodyshop_tmi_settings s,
         LATERAL jsonb_each(coalesce(s.branches, '{}'::jsonb)) AS e(k, v)
    WHERE nullif(btrim(coalesce(v ->> 'workshop', '')), '') IS NOT NULL
  )
  SELECT
    c.code_u LIKE '3000840%'
    OR c.code_u LIKE '500A840%'
    OR c.code_u LIKE '500A841%'
    OR c.code_u LIKE '3001440%'
    OR c.name_u LIKE '%FIRST MOBITAL%'
    OR c.name_u LIKE '%TECHWHEELS%'
    OR (c.code_u <> '' AND EXISTS (SELECT 1 FROM configured_codes cfg WHERE cfg.code_u = c.code_u))
  FROM cleaned c;
$$;

COMMENT ON FUNCTION public.tmi_is_our_workshop(text, text) IS
  'DBL-0364: True when a TMI ClaimStatusView row belongs to First Mobital / Techwheels dealer codes or configured bodyshop_tmi_settings workshops.';

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.tmi_claim_status_uploads (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  upload_session_id uuid NOT NULL UNIQUE,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  uploaded_by uuid DEFAULT auth.uid(),
  uploaded_by_email text,
  file_name text,
  sheet_name text,
  file_hash text,
  row_count integer NOT NULL DEFAULT 0,
  our_workshop_row_count integer NOT NULL DEFAULT 0,
  inserted_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.tmi_claim_status_uploads IS
  'DBL-0364: Upload log for periodic (every 15 days) TMI portal ClaimStatusView CSV/Excel imports on /import.';

CREATE INDEX IF NOT EXISTS idx_tmi_claim_status_uploads_uploaded_at
  ON public.tmi_claim_status_uploads (uploaded_at DESC);

CREATE TABLE IF NOT EXISTS public.tmi_claim_status_records (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_key text NOT NULL,
  oem text,
  claim_intimation_dealer text,
  workshop_name text,
  workshop_code text,
  is_our_workshop boolean NOT NULL DEFAULT false,
  ic_short_name text,
  customer_name text,
  policy_no text,
  policy_no_key text,
  ic_claim_number text,
  ic_claim_no_key text,
  accident_date timestamptz,
  accident_date_raw text,
  claim_notification_date timestamptz,
  claim_notification_date_raw text,
  claim_notification_no text,
  claim_notification_no_key text,
  claim_reg_date timestamptz,
  claim_reg_date_raw text,
  claim_reg_no text,
  claim_reg_no_key text,
  policy_source text,
  claim_source text,
  status text,
  main_status text,
  veh_regist_no text,
  veh_regist_key text,
  surveyor_appoint_date timestamptz,
  surveyor_appoint_date_raw text,
  surveyor_visit_date date,
  surveyor_visit_date_raw text,
  nature_of_loss text,
  claim_intimated_agent_id text,
  ic_status text,
  claim_drop_remarks text,
  source_row_number integer,
  source_file_name text,
  first_imported_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_upload_session_id uuid REFERENCES public.tmi_claim_status_uploads (upload_session_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tmi_claim_status_records_record_key_uniq UNIQUE (record_key)
);

COMMENT ON TABLE public.tmi_claim_status_records IS
  'DBL-0364: Cumulative TMI portal ClaimStatusView rows upserted every 15 days (keyed by CLAIM_REG_NO / CLAIM_NOTIFICATION_NO).';

CREATE INDEX IF NOT EXISTS idx_tmi_claim_status_ic_claim_key
  ON public.tmi_claim_status_records (ic_claim_no_key)
  WHERE ic_claim_no_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tmi_claim_status_policy_key
  ON public.tmi_claim_status_records (policy_no_key)
  WHERE policy_no_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tmi_claim_status_veh_regist_key
  ON public.tmi_claim_status_records (veh_regist_key)
  WHERE veh_regist_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tmi_claim_status_notif_key
  ON public.tmi_claim_status_records (claim_notification_no_key)
  WHERE claim_notification_no_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tmi_claim_status_reg_no_key
  ON public.tmi_claim_status_records (claim_reg_no_key)
  WHERE claim_reg_no_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tmi_claim_status_workshop_main_status
  ON public.tmi_claim_status_records (is_our_workshop, main_status);

CREATE INDEX IF NOT EXISTS idx_tmi_claim_status_last_upload_session
  ON public.tmi_claim_status_records (last_upload_session_id)
  WHERE last_upload_session_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_tmi_claim_status_records_updated_at ON public.tmi_claim_status_records;
CREATE TRIGGER trg_tmi_claim_status_records_updated_at
  BEFORE UPDATE ON public.tmi_claim_status_records
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Row-Level Security & Table Grants
-- ---------------------------------------------------------------------------

ALTER TABLE public.tmi_claim_status_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tmi_claim_status_records ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tmi_claim_status_uploads_select ON public.tmi_claim_status_uploads;
CREATE POLICY tmi_claim_status_uploads_select
  ON public.tmi_claim_status_uploads
  FOR SELECT
  TO authenticated
  USING (public.tmi_claim_status_can_view());

DROP POLICY IF EXISTS tmi_claim_status_uploads_manage ON public.tmi_claim_status_uploads;
CREATE POLICY tmi_claim_status_uploads_manage
  ON public.tmi_claim_status_uploads
  FOR ALL
  TO authenticated
  USING (public.tmi_claim_status_can_manage())
  WITH CHECK (public.tmi_claim_status_can_manage());

DROP POLICY IF EXISTS tmi_claim_status_records_select ON public.tmi_claim_status_records;
CREATE POLICY tmi_claim_status_records_select
  ON public.tmi_claim_status_records
  FOR SELECT
  TO authenticated
  USING (public.tmi_claim_status_can_view());

DROP POLICY IF EXISTS tmi_claim_status_records_manage ON public.tmi_claim_status_records;
CREATE POLICY tmi_claim_status_records_manage
  ON public.tmi_claim_status_records
  FOR ALL
  TO authenticated
  USING (public.tmi_claim_status_can_manage())
  WITH CHECK (public.tmi_claim_status_can_manage());

REVOKE ALL ON TABLE public.tmi_claim_status_uploads FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.tmi_claim_status_records FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.tmi_claim_status_uploads TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.tmi_claim_status_records TO authenticated;
GRANT ALL ON TABLE public.tmi_claim_status_uploads TO service_role;
GRANT ALL ON TABLE public.tmi_claim_status_records TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Import RPC (supports chunked calls sharing p_upload_session_id)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.apply_tmi_claim_status_import(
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
  v_chunk_rows integer := 0;
  v_our_workshop_rows integer := 0;
  v_inserted integer := 0;
  v_updated integer := 0;
  v_total_rows integer := 0;
  v_total_our_workshop integer := 0;
  v_total_inserted integer := 0;
  v_total_updated integer := 0;
BEGIN
  IF NOT public.tmi_claim_status_can_manage() THEN
    RAISE EXCEPTION 'Permission denied for TMI claim status import';
  END IF;

  IF p_upload_session_id IS NULL THEN
    RAISE EXCEPTION 'p_upload_session_id is required';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'p_rows must be a JSON array';
  END IF;

  INSERT INTO public.tmi_claim_status_uploads (
    upload_session_id,
    uploaded_by,
    uploaded_by_email,
    file_name,
    sheet_name,
    file_hash,
    row_count,
    our_workshop_row_count,
    inserted_count,
    updated_count,
    skipped_count
  ) VALUES (
    p_upload_session_id,
    auth.uid(),
    nullif(btrim(p_uploaded_by_email), ''),
    nullif(btrim(p_file_name), ''),
    nullif(btrim(p_sheet_name), ''),
    nullif(btrim(p_file_hash), ''),
    0,
    0,
    0,
    0,
    greatest(coalesce(p_skipped_blank_rows, 0), 0)
  )
  ON CONFLICT (upload_session_id) DO UPDATE SET
    file_name = coalesce(excluded.file_name, public.tmi_claim_status_uploads.file_name),
    sheet_name = coalesce(excluded.sheet_name, public.tmi_claim_status_uploads.sheet_name),
    file_hash = coalesce(excluded.file_hash, public.tmi_claim_status_uploads.file_hash),
    skipped_count = greatest(public.tmi_claim_status_uploads.skipped_count, excluded.skipped_count);

  WITH raw_rows AS (
    SELECT
      nullif(btrim(r.record_key), '') AS record_key_in,
      nullif(btrim(r.oem), '') AS oem,
      nullif(btrim(r.claim_intimation_dealer), '') AS claim_intimation_dealer,
      nullif(btrim(r.workshop_name), '') AS workshop_name,
      public.tmi_clean_token(r.workshop_code) AS workshop_code,
      nullif(btrim(r.ic_short_name), '') AS ic_short_name,
      nullif(regexp_replace(btrim(coalesce(r.customer_name, '')), '\s+', ' ', 'g'), '') AS customer_name,
      public.tmi_clean_token(r.policy_no) AS policy_no,
      public.tmi_clean_token(r.ic_claim_number) AS ic_claim_number,
      CASE WHEN nullif(btrim(r.accident_date), '') IS NOT NULL THEN r.accident_date::timestamptz ELSE NULL END AS accident_date,
      nullif(btrim(r.accident_date_raw), '') AS accident_date_raw,
      CASE WHEN nullif(btrim(r.claim_notification_date), '') IS NOT NULL THEN r.claim_notification_date::timestamptz ELSE NULL END AS claim_notification_date,
      nullif(btrim(r.claim_notification_date_raw), '') AS claim_notification_date_raw,
      public.tmi_clean_token(r.claim_notification_no) AS claim_notification_no,
      CASE WHEN nullif(btrim(r.claim_reg_date), '') IS NOT NULL THEN r.claim_reg_date::timestamptz ELSE NULL END AS claim_reg_date,
      nullif(btrim(r.claim_reg_date_raw), '') AS claim_reg_date_raw,
      public.tmi_clean_token(r.claim_reg_no) AS claim_reg_no,
      nullif(btrim(r.policy_source), '') AS policy_source,
      nullif(btrim(r.claim_source), '') AS claim_source,
      nullif(btrim(r.status), '') AS status,
      nullif(btrim(r.main_status), '') AS main_status,
      public.tmi_clean_token(r.veh_regist_no) AS veh_regist_no,
      CASE WHEN nullif(btrim(r.surveyor_appoint_date), '') IS NOT NULL THEN r.surveyor_appoint_date::timestamptz ELSE NULL END AS surveyor_appoint_date,
      nullif(btrim(r.surveyor_appoint_date_raw), '') AS surveyor_appoint_date_raw,
      CASE WHEN nullif(btrim(r.surveyor_visit_date), '') IS NOT NULL THEN r.surveyor_visit_date::date ELSE NULL END AS surveyor_visit_date,
      nullif(btrim(r.surveyor_visit_date_raw), '') AS surveyor_visit_date_raw,
      nullif(btrim(r.nature_of_loss), '') AS nature_of_loss,
      public.tmi_clean_token(r.claim_intimated_agent_id) AS claim_intimated_agent_id,
      nullif(btrim(r.ic_status), '') AS ic_status,
      CASE
        WHEN nullif(btrim(r.claim_drop_remarks), '') IN ('-', '--', 'N/A', 'NA') THEN NULL
        ELSE nullif(btrim(r.claim_drop_remarks), '')
      END AS claim_drop_remarks,
      r.source_row_number,
      coalesce(nullif(btrim(r.source_file_name), ''), nullif(btrim(p_file_name), '')) AS source_file_name
    FROM jsonb_to_recordset(p_rows) AS r(
      record_key text,
      oem text,
      claim_intimation_dealer text,
      workshop_name text,
      workshop_code text,
      ic_short_name text,
      customer_name text,
      policy_no text,
      ic_claim_number text,
      accident_date text,
      accident_date_raw text,
      claim_notification_date text,
      claim_notification_date_raw text,
      claim_notification_no text,
      claim_reg_date text,
      claim_reg_date_raw text,
      claim_reg_no text,
      policy_source text,
      claim_source text,
      status text,
      main_status text,
      veh_regist_no text,
      surveyor_appoint_date text,
      surveyor_appoint_date_raw text,
      surveyor_visit_date text,
      surveyor_visit_date_raw text,
      nature_of_loss text,
      claim_intimated_agent_id text,
      ic_status text,
      claim_drop_remarks text,
      source_row_number integer,
      source_file_name text
    )
  ),
  keyed AS (
    SELECT
      coalesce(
        rr.record_key_in,
        CASE WHEN rr.claim_reg_no IS NOT NULL THEN 'REG:' || upper(rr.claim_reg_no) END,
        CASE WHEN rr.claim_notification_no IS NOT NULL THEN 'NOTIF:' || upper(rr.claim_notification_no) END,
        CASE WHEN rr.ic_claim_number IS NOT NULL THEN 'IC:' || upper(rr.ic_claim_number) END
      ) AS record_key,
      rr.*,
      public.tmi_is_our_workshop(rr.workshop_code, rr.workshop_name) AS is_our_workshop,
      public.tmi_normalize_policy_no(rr.policy_no) AS policy_no_key,
      public.normalize_insurance_claim_no(rr.ic_claim_number) AS ic_claim_no_key,
      public.normalize_insurance_claim_no(rr.claim_notification_no) AS claim_notification_no_key,
      public.normalize_insurance_claim_no(rr.claim_reg_no) AS claim_reg_no_key,
      public.normalize_registration_key(rr.veh_regist_no) AS veh_regist_key
    FROM raw_rows rr
  ),
  deduped AS (
    SELECT DISTINCT ON (k.record_key)
      k.*
    FROM keyed k
    WHERE k.record_key IS NOT NULL
    ORDER BY k.record_key, coalesce(k.source_row_number, 0) DESC
  ),
  upserted AS (
    INSERT INTO public.tmi_claim_status_records (
      record_key,
      oem,
      claim_intimation_dealer,
      workshop_name,
      workshop_code,
      is_our_workshop,
      ic_short_name,
      customer_name,
      policy_no,
      policy_no_key,
      ic_claim_number,
      ic_claim_no_key,
      accident_date,
      accident_date_raw,
      claim_notification_date,
      claim_notification_date_raw,
      claim_notification_no,
      claim_notification_no_key,
      claim_reg_date,
      claim_reg_date_raw,
      claim_reg_no,
      claim_reg_no_key,
      policy_source,
      claim_source,
      status,
      main_status,
      veh_regist_no,
      veh_regist_key,
      surveyor_appoint_date,
      surveyor_appoint_date_raw,
      surveyor_visit_date,
      surveyor_visit_date_raw,
      nature_of_loss,
      claim_intimated_agent_id,
      ic_status,
      claim_drop_remarks,
      source_row_number,
      source_file_name,
      last_seen_at,
      last_upload_session_id
    )
    SELECT
      d.record_key,
      d.oem,
      d.claim_intimation_dealer,
      d.workshop_name,
      d.workshop_code,
      d.is_our_workshop,
      d.ic_short_name,
      d.customer_name,
      d.policy_no,
      d.policy_no_key,
      d.ic_claim_number,
      d.ic_claim_no_key,
      d.accident_date,
      d.accident_date_raw,
      d.claim_notification_date,
      d.claim_notification_date_raw,
      d.claim_notification_no,
      d.claim_notification_no_key,
      d.claim_reg_date,
      d.claim_reg_date_raw,
      d.claim_reg_no,
      d.claim_reg_no_key,
      d.policy_source,
      d.claim_source,
      d.status,
      d.main_status,
      d.veh_regist_no,
      d.veh_regist_key,
      d.surveyor_appoint_date,
      d.surveyor_appoint_date_raw,
      d.surveyor_visit_date,
      d.surveyor_visit_date_raw,
      d.nature_of_loss,
      d.claim_intimated_agent_id,
      d.ic_status,
      d.claim_drop_remarks,
      d.source_row_number,
      d.source_file_name,
      now(),
      p_upload_session_id
    FROM deduped d
    ON CONFLICT (record_key) DO UPDATE SET
      oem = coalesce(excluded.oem, public.tmi_claim_status_records.oem),
      claim_intimation_dealer = coalesce(excluded.claim_intimation_dealer, public.tmi_claim_status_records.claim_intimation_dealer),
      workshop_name = coalesce(excluded.workshop_name, public.tmi_claim_status_records.workshop_name),
      workshop_code = coalesce(excluded.workshop_code, public.tmi_claim_status_records.workshop_code),
      is_our_workshop = excluded.is_our_workshop,
      ic_short_name = coalesce(excluded.ic_short_name, public.tmi_claim_status_records.ic_short_name),
      customer_name = coalesce(excluded.customer_name, public.tmi_claim_status_records.customer_name),
      policy_no = coalesce(excluded.policy_no, public.tmi_claim_status_records.policy_no),
      policy_no_key = coalesce(excluded.policy_no_key, public.tmi_claim_status_records.policy_no_key),
      ic_claim_number = coalesce(excluded.ic_claim_number, public.tmi_claim_status_records.ic_claim_number),
      ic_claim_no_key = coalesce(excluded.ic_claim_no_key, public.tmi_claim_status_records.ic_claim_no_key),
      accident_date = coalesce(excluded.accident_date, public.tmi_claim_status_records.accident_date),
      accident_date_raw = coalesce(excluded.accident_date_raw, public.tmi_claim_status_records.accident_date_raw),
      claim_notification_date = coalesce(excluded.claim_notification_date, public.tmi_claim_status_records.claim_notification_date),
      claim_notification_date_raw = coalesce(excluded.claim_notification_date_raw, public.tmi_claim_status_records.claim_notification_date_raw),
      claim_notification_no = coalesce(excluded.claim_notification_no, public.tmi_claim_status_records.claim_notification_no),
      claim_notification_no_key = coalesce(excluded.claim_notification_no_key, public.tmi_claim_status_records.claim_notification_no_key),
      claim_reg_date = coalesce(excluded.claim_reg_date, public.tmi_claim_status_records.claim_reg_date),
      claim_reg_date_raw = coalesce(excluded.claim_reg_date_raw, public.tmi_claim_status_records.claim_reg_date_raw),
      claim_reg_no = coalesce(excluded.claim_reg_no, public.tmi_claim_status_records.claim_reg_no),
      claim_reg_no_key = coalesce(excluded.claim_reg_no_key, public.tmi_claim_status_records.claim_reg_no_key),
      policy_source = coalesce(excluded.policy_source, public.tmi_claim_status_records.policy_source),
      claim_source = coalesce(excluded.claim_source, public.tmi_claim_status_records.claim_source),
      status = coalesce(excluded.status, public.tmi_claim_status_records.status),
      main_status = coalesce(excluded.main_status, public.tmi_claim_status_records.main_status),
      veh_regist_no = coalesce(excluded.veh_regist_no, public.tmi_claim_status_records.veh_regist_no),
      veh_regist_key = coalesce(excluded.veh_regist_key, public.tmi_claim_status_records.veh_regist_key),
      surveyor_appoint_date = coalesce(excluded.surveyor_appoint_date, public.tmi_claim_status_records.surveyor_appoint_date),
      surveyor_appoint_date_raw = coalesce(excluded.surveyor_appoint_date_raw, public.tmi_claim_status_records.surveyor_appoint_date_raw),
      surveyor_visit_date = coalesce(excluded.surveyor_visit_date, public.tmi_claim_status_records.surveyor_visit_date),
      surveyor_visit_date_raw = coalesce(excluded.surveyor_visit_date_raw, public.tmi_claim_status_records.surveyor_visit_date_raw),
      nature_of_loss = coalesce(excluded.nature_of_loss, public.tmi_claim_status_records.nature_of_loss),
      claim_intimated_agent_id = coalesce(excluded.claim_intimated_agent_id, public.tmi_claim_status_records.claim_intimated_agent_id),
      ic_status = coalesce(excluded.ic_status, public.tmi_claim_status_records.ic_status),
      claim_drop_remarks = excluded.claim_drop_remarks,
      source_row_number = excluded.source_row_number,
      source_file_name = excluded.source_file_name,
      last_seen_at = now(),
      last_upload_session_id = p_upload_session_id
    RETURNING (xmax = 0) AS is_inserted, is_our_workshop
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE is_our_workshop)::integer,
    count(*) FILTER (WHERE is_inserted)::integer,
    count(*) FILTER (WHERE NOT is_inserted)::integer
  INTO v_chunk_rows, v_our_workshop_rows, v_inserted, v_updated
  FROM upserted;

  UPDATE public.tmi_claim_status_uploads
  SET
    row_count = row_count + v_chunk_rows,
    our_workshop_row_count = our_workshop_row_count + v_our_workshop_rows,
    inserted_count = inserted_count + v_inserted,
    updated_count = updated_count + v_updated,
    uploaded_at = now()
  WHERE upload_session_id = p_upload_session_id
  RETURNING row_count, our_workshop_row_count, inserted_count, updated_count
  INTO v_total_rows, v_total_our_workshop, v_total_inserted, v_total_updated;

  RETURN jsonb_build_object(
    'upload_session_id', p_upload_session_id,
    'chunk_row_count', v_chunk_rows,
    'chunk_inserted_count', v_inserted,
    'chunk_updated_count', v_updated,
    'row_count', v_total_rows,
    'our_workshop_row_count', v_total_our_workshop,
    'inserted_count', v_total_inserted,
    'updated_count', v_total_updated
  );
END;
$$;

COMMENT ON FUNCTION public.apply_tmi_claim_status_import(uuid, text, text, text, jsonb, text, integer) IS
  'DBL-0364: Chunk-safe upsert of TMI portal ClaimStatusView rows into tmi_claim_status_records and upload session summary.';

-- ---------------------------------------------------------------------------
-- 5. Mismatch Detection RPC (Car No / Policy No / Claim No)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.list_tmi_claim_status_mismatches(
  p_branch text DEFAULT NULL::text,
  p_our_workshop_only boolean DEFAULT true,
  p_include_missing boolean DEFAULT true
)
RETURNS TABLE (
  repair_card_id integer,
  job_card_no text,
  branch text,
  overall_status text,
  received_at timestamptz,
  sa_name text,
  customer_name text,
  insurance_company text,
  card_reg_number text,
  card_policy_no text,
  card_claim_no text,
  tmi_record_id bigint,
  tmi_veh_regist_no text,
  tmi_policy_no text,
  tmi_ic_claim_number text,
  tmi_claim_notification_no text,
  tmi_claim_reg_no text,
  tmi_customer_name text,
  tmi_ic_short_name text,
  tmi_workshop_name text,
  tmi_workshop_code text,
  tmi_status text,
  tmi_main_status text,
  tmi_claim_reg_date timestamptz,
  tmi_accident_date timestamptz,
  match_tier integer,
  match_reason text,
  reg_status text,
  policy_status text,
  claim_status text,
  mismatch_fields text[],
  has_value_diff boolean,
  has_missing_field boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF NOT public.tmi_claim_status_can_view() THEN
    RAISE EXCEPTION 'Permission denied to view TMI claim status mismatches';
  END IF;

  RETURN QUERY
  WITH tmi_pool AS (
    SELECT
      t.id,
      t.veh_regist_no,
      t.veh_regist_key,
      t.policy_no,
      t.policy_no_key,
      t.ic_claim_number,
      t.ic_claim_no_key,
      t.claim_notification_no,
      t.claim_notification_no_key,
      t.claim_reg_no,
      t.claim_reg_no_key,
      t.customer_name,
      t.ic_short_name,
      t.workshop_name,
      t.workshop_code,
      t.is_our_workshop,
      t.status,
      t.main_status,
      t.claim_reg_date,
      t.claim_notification_date,
      t.accident_date,
      coalesce(t.claim_reg_date, t.claim_notification_date, t.accident_date) AS ref_ts,
      (coalesce(t.claim_drop_remarks, '') ILIKE 'DUPLICATE_CLAIM%') AS is_dropped_dup
    FROM public.tmi_claim_status_records t
    WHERE (NOT coalesce(p_our_workshop_only, true)) OR t.is_our_workshop
  ),
  policy_counts AS (
    SELECT tp.policy_no_key, count(*)::integer AS cnt
    FROM tmi_pool tp
    WHERE tp.policy_no_key IS NOT NULL
      AND NOT tp.is_dropped_dup
    GROUP BY tp.policy_no_key
  ),
  cards AS (
    SELECT
      c.id AS repair_card_id,
      c.job_card_no,
      c.branch,
      c.overall_status,
      c.received_at,
      coalesce(c.claim_intimated_at, c.received_at, c.created_at) AS ref_ts,
      c.sa_name,
      c.customer_name,
      c.insurance_company,
      nullif(btrim(c.reg_number), '') AS card_reg_number,
      public.normalize_registration_key(c.reg_number) AS card_reg_key,
      public.tmi_clean_token(c.insurance_policy_no) AS card_policy_no,
      public.tmi_normalize_policy_no(c.insurance_policy_no) AS card_policy_key,
      public.tmi_clean_token(c.claim_intimation_no) AS card_claim_raw,
      public._bodyshop_claim_is_placeholder(c.claim_intimation_no) AS card_claim_is_placeholder,
      CASE
        WHEN public._bodyshop_claim_is_placeholder(c.claim_intimation_no) THEN NULL
        ELSE public.normalize_insurance_claim_no(public.tmi_clean_token(c.claim_intimation_no))
      END AS card_claim_key
    FROM public.bodyshop_repair_cards c
    WHERE lower(btrim(coalesce(c.overall_status, 'active'))) <> 'cancelled'
      AND lower(btrim(coalesce(c.customer_type, ''))) NOT IN ('cash', 'foc')
      AND (
        p_branch IS NULL
        OR btrim(p_branch) = ''
        OR lower(btrim(p_branch)) = 'all'
        OR c.branch = p_branch
      )
  ),
  -- Tier 1: Exact IC Claim No match (highest confidence anchor)
  tier1 AS (
    SELECT DISTINCT ON (c.repair_card_id)
      c.repair_card_id,
      t.id AS tmi_id,
      1 AS match_tier,
      'Matched by Claim No'::text AS match_reason
    FROM cards c
    JOIN tmi_pool t
      ON c.card_claim_key IS NOT NULL
     AND t.ic_claim_no_key = c.card_claim_key
    ORDER BY
      c.repair_card_id,
      t.is_dropped_dup ASC,
      t.is_our_workshop DESC,
      (CASE WHEN c.card_policy_key IS NOT NULL AND t.policy_no_key = c.card_policy_key THEN 0 ELSE 1 END),
      (CASE WHEN c.card_reg_key IS NOT NULL AND t.veh_regist_key = c.card_reg_key THEN 0 ELSE 1 END),
      abs(extract(epoch FROM coalesce(t.ref_ts, c.ref_ts) - coalesce(c.ref_ts, t.ref_ts))) ASC NULLS LAST,
      t.id DESC
  ),
  -- Tier 2: Card's claim field holds TMI notification/registration no instead of IC claim no
  tier2 AS (
    SELECT DISTINCT ON (c.repair_card_id)
      c.repair_card_id,
      t.id AS tmi_id,
      2 AS match_tier,
      'TMI Ref entered as Claim No'::text AS match_reason
    FROM cards c
    JOIN tmi_pool t
      ON c.card_claim_key IS NOT NULL
     AND (t.claim_notification_no_key = c.card_claim_key OR t.claim_reg_no_key = c.card_claim_key)
    WHERE NOT EXISTS (SELECT 1 FROM tier1 m WHERE m.repair_card_id = c.repair_card_id)
    ORDER BY
      c.repair_card_id,
      t.is_dropped_dup ASC,
      t.is_our_workshop DESC,
      t.id DESC
  ),
  claimed_tmi_12 AS (
    SELECT tmi_id FROM tier1
    UNION
    SELECT tmi_id FROM tier2
  ),
  -- Tier 3: Both Policy No AND Car No match (skip TMI rows already exact-matched to another card)
  tier3 AS (
    SELECT DISTINCT ON (c.repair_card_id)
      c.repair_card_id,
      t.id AS tmi_id,
      3 AS match_tier,
      'Matched by Policy + Car No'::text AS match_reason
    FROM cards c
    JOIN tmi_pool t
      ON c.card_policy_key IS NOT NULL
     AND c.card_reg_key IS NOT NULL
     AND t.policy_no_key = c.card_policy_key
     AND t.veh_regist_key = c.card_reg_key
    LEFT JOIN policy_counts pc ON pc.policy_no_key = t.policy_no_key
    WHERE NOT EXISTS (SELECT 1 FROM tier1 m WHERE m.repair_card_id = c.repair_card_id)
      AND NOT EXISTS (SELECT 1 FROM tier2 m WHERE m.repair_card_id = c.repair_card_id)
      AND NOT EXISTS (SELECT 1 FROM claimed_tmi_12 ct WHERE ct.tmi_id = t.id)
      AND (
        t.ref_ts IS NULL
        OR c.ref_ts IS NULL
        OR abs(extract(epoch FROM (t.ref_ts - c.ref_ts))) <= 120 * 86400
        OR coalesce(pc.cnt, 0) = 1
      )
    ORDER BY
      c.repair_card_id,
      t.is_dropped_dup ASC,
      t.is_our_workshop DESC,
      abs(extract(epoch FROM coalesce(t.ref_ts, c.ref_ts) - coalesce(c.ref_ts, t.ref_ts))) ASC NULLS LAST,
      t.id DESC
  ),
  claimed_tmi_123 AS (
    SELECT tmi_id FROM claimed_tmi_12
    UNION
    SELECT tmi_id FROM tier3
  ),
  -- Tier 4: Policy No match alone (catches Car No typos & TMI rows with blank VEH_REGIST_NO)
  tier4 AS (
    SELECT DISTINCT ON (c.repair_card_id)
      c.repair_card_id,
      t.id AS tmi_id,
      4 AS match_tier,
      'Matched by Policy No'::text AS match_reason
    FROM cards c
    JOIN tmi_pool t
      ON c.card_policy_key IS NOT NULL
     AND t.policy_no_key = c.card_policy_key
    LEFT JOIN policy_counts pc ON pc.policy_no_key = t.policy_no_key
    WHERE NOT EXISTS (SELECT 1 FROM tier1 m WHERE m.repair_card_id = c.repair_card_id)
      AND NOT EXISTS (SELECT 1 FROM tier2 m WHERE m.repair_card_id = c.repair_card_id)
      AND NOT EXISTS (SELECT 1 FROM tier3 m WHERE m.repair_card_id = c.repair_card_id)
      AND NOT EXISTS (SELECT 1 FROM claimed_tmi_123 ct WHERE ct.tmi_id = t.id)
      AND (
        t.ref_ts IS NULL
        OR c.ref_ts IS NULL
        OR abs(extract(epoch FROM (t.ref_ts - c.ref_ts))) <= 120 * 86400
        OR coalesce(pc.cnt, 0) = 1
      )
    ORDER BY
      c.repair_card_id,
      t.is_dropped_dup ASC,
      t.is_our_workshop DESC,
      (CASE WHEN t.veh_regist_key IS NOT NULL THEN 0 ELSE 1 END),
      abs(extract(epoch FROM coalesce(t.ref_ts, c.ref_ts) - coalesce(c.ref_ts, t.ref_ts))) ASC NULLS LAST,
      t.id DESC
  ),
  claimed_tmi_1234 AS (
    SELECT tmi_id FROM claimed_tmi_123
    UNION
    SELECT tmi_id FROM tier4
  ),
  -- Tier 5: Car No match alone (catches Policy No typos/blanks & Claim No typos/blanks)
  tier5 AS (
    SELECT DISTINCT ON (c.repair_card_id)
      c.repair_card_id,
      t.id AS tmi_id,
      5 AS match_tier,
      'Matched by Car No'::text AS match_reason
    FROM cards c
    JOIN tmi_pool t
      ON c.card_reg_key IS NOT NULL
     AND t.veh_regist_key = c.card_reg_key
    WHERE NOT EXISTS (SELECT 1 FROM tier1 m WHERE m.repair_card_id = c.repair_card_id)
      AND NOT EXISTS (SELECT 1 FROM tier2 m WHERE m.repair_card_id = c.repair_card_id)
      AND NOT EXISTS (SELECT 1 FROM tier3 m WHERE m.repair_card_id = c.repair_card_id)
      AND NOT EXISTS (SELECT 1 FROM tier4 m WHERE m.repair_card_id = c.repair_card_id)
      AND NOT EXISTS (SELECT 1 FROM claimed_tmi_1234 ct WHERE ct.tmi_id = t.id)
      AND (
        t.ref_ts IS NULL
        OR c.ref_ts IS NULL
        OR abs(extract(epoch FROM (t.ref_ts - c.ref_ts))) <= 90 * 86400
      )
    ORDER BY
      c.repair_card_id,
      t.is_dropped_dup ASC,
      t.is_our_workshop DESC,
      abs(extract(epoch FROM coalesce(t.ref_ts, c.ref_ts) - coalesce(c.ref_ts, t.ref_ts))) ASC NULLS LAST,
      t.id DESC
  ),
  all_matches AS (
    SELECT * FROM tier1
    UNION ALL
    SELECT * FROM tier2
    UNION ALL
    SELECT * FROM tier3
    UNION ALL
    SELECT * FROM tier4
    UNION ALL
    SELECT * FROM tier5
  ),
  evaluated AS (
    SELECT
      c.repair_card_id,
      c.job_card_no,
      c.branch,
      c.overall_status,
      c.received_at,
      c.sa_name,
      c.customer_name,
      c.insurance_company,
      c.card_reg_number,
      c.card_policy_no,
      c.card_claim_raw AS card_claim_no,
      t.id AS tmi_record_id,
      t.veh_regist_no AS tmi_veh_regist_no,
      t.policy_no AS tmi_policy_no,
      t.ic_claim_number AS tmi_ic_claim_number,
      t.claim_notification_no AS tmi_claim_notification_no,
      t.claim_reg_no AS tmi_claim_reg_no,
      t.customer_name AS tmi_customer_name,
      t.ic_short_name AS tmi_ic_short_name,
      t.workshop_name AS tmi_workshop_name,
      t.workshop_code AS tmi_workshop_code,
      t.status AS tmi_status,
      t.main_status AS tmi_main_status,
      t.claim_reg_date AS tmi_claim_reg_date,
      t.accident_date AS tmi_accident_date,
      m.match_tier,
      m.match_reason,
      CASE
        WHEN t.veh_regist_key IS NULL THEN 'missing_in_tmi'
        WHEN c.card_reg_key IS NULL THEN 'missing_in_record'
        WHEN c.card_reg_key = t.veh_regist_key THEN 'match'
        ELSE 'mismatch'
      END AS reg_status,
      CASE
        WHEN t.policy_no_key IS NULL THEN 'missing_in_tmi'
        WHEN c.card_policy_key IS NULL THEN 'missing_in_record'
        WHEN c.card_policy_key = t.policy_no_key THEN 'match'
        ELSE 'mismatch'
      END AS policy_status,
      CASE
        WHEN t.ic_claim_no_key IS NULL THEN 'missing_in_tmi'
        WHEN c.card_claim_key IS NULL THEN 'missing_in_record'
        WHEN c.card_claim_key = t.ic_claim_no_key THEN 'match'
        ELSE 'mismatch'
      END AS claim_status
    FROM all_matches m
    JOIN cards c ON c.repair_card_id = m.repair_card_id
    JOIN tmi_pool t ON t.id = m.tmi_id
  ),
  flagged AS (
    SELECT
      e.*,
      array_remove(ARRAY[
        CASE WHEN e.reg_status = 'mismatch' OR (coalesce(p_include_missing, true) AND e.reg_status = 'missing_in_record') THEN 'car_no' END,
        CASE WHEN e.policy_status = 'mismatch' OR (coalesce(p_include_missing, true) AND e.policy_status = 'missing_in_record') THEN 'policy_no' END,
        CASE WHEN e.claim_status = 'mismatch' OR (coalesce(p_include_missing, true) AND e.claim_status = 'missing_in_record') THEN 'claim_no' END
      ], NULL) AS mismatch_fields,
      (e.reg_status = 'mismatch' OR e.policy_status = 'mismatch' OR e.claim_status = 'mismatch') AS has_value_diff,
      (e.reg_status = 'missing_in_record' OR e.policy_status = 'missing_in_record' OR e.claim_status = 'missing_in_record') AS has_missing_field
    FROM evaluated e
  )
  SELECT
    f.repair_card_id,
    f.job_card_no,
    f.branch,
    f.overall_status,
    f.received_at,
    f.sa_name,
    f.customer_name,
    f.insurance_company,
    f.card_reg_number,
    f.card_policy_no,
    f.card_claim_no,
    f.tmi_record_id,
    f.tmi_veh_regist_no,
    f.tmi_policy_no,
    f.tmi_ic_claim_number,
    f.tmi_claim_notification_no,
    f.tmi_claim_reg_no,
    f.tmi_customer_name,
    f.tmi_ic_short_name,
    f.tmi_workshop_name,
    f.tmi_workshop_code,
    f.tmi_status,
    f.tmi_main_status,
    f.tmi_claim_reg_date,
    f.tmi_accident_date,
    f.match_tier,
    f.match_reason,
    f.reg_status,
    f.policy_status,
    f.claim_status,
    f.mismatch_fields,
    f.has_value_diff,
    f.has_missing_field
  FROM flagged f
  WHERE coalesce(array_length(f.mismatch_fields, 1), 0) > 0
  ORDER BY
    f.has_value_diff DESC,
    f.match_tier ASC,
    f.received_at DESC NULLS LAST,
    f.repair_card_id DESC;
END;
$$;

COMMENT ON FUNCTION public.list_tmi_claim_status_mismatches(text, boolean, boolean) IS
  'DBL-0364: Compares bodyshop_repair_cards against tmi_claim_status_records and returns mismatches or missing values in Car No, Policy No, and Claim No.';

-- ---------------------------------------------------------------------------
-- 6. Audited Manual Correction RPC
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.correct_bodyshop_record_from_tmi(
  p_repair_card_id integer,
  p_reg_number text DEFAULT NULL::text,
  p_update_reg boolean DEFAULT false,
  p_insurance_policy_no text DEFAULT NULL::text,
  p_update_policy boolean DEFAULT false,
  p_claim_intimation_no text DEFAULT NULL::text,
  p_update_claim boolean DEFAULT false,
  p_tmi_record_id bigint DEFAULT NULL::bigint,
  p_note text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_new_reg text;
  v_new_policy text;
  v_new_claim text;
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF NOT public.tmi_claim_status_can_manage() THEN
    RAISE EXCEPTION 'Permission denied to correct bodyshop repair card records';
  END IF;

  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RAISE EXCEPTION 'p_repair_card_id is required';
  END IF;

  IF NOT (coalesce(p_update_reg, false) OR coalesce(p_update_policy, false) OR coalesce(p_update_claim, false)) THEN
    RAISE EXCEPTION 'Select at least one field (Car No, Policy No, or Claim No) to update';
  END IF;

  SELECT * INTO v_card
  FROM public.bodyshop_repair_cards
  WHERE id = p_repair_card_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Repair card % not found', p_repair_card_id;
  END IF;

  v_new_reg := v_card.reg_number;
  v_new_policy := v_card.insurance_policy_no;
  v_new_claim := v_card.claim_intimation_no;

  IF coalesce(p_update_reg, false) THEN
    v_new_reg := public.normalize_registration_key(p_reg_number);
    IF v_new_reg IS NULL THEN
      RAISE EXCEPTION 'Car number cannot be blank when updating Car No';
    END IF;
  END IF;

  IF coalesce(p_update_policy, false) THEN
    v_new_policy := public.tmi_clean_token(p_insurance_policy_no);
  END IF;

  IF coalesce(p_update_claim, false) THEN
    v_new_claim := public.tmi_clean_token(p_claim_intimation_no);
  END IF;

  v_before := jsonb_build_object(
    'reg_number', v_card.reg_number,
    'insurance_policy_no', v_card.insurance_policy_no,
    'claim_intimation_no', v_card.claim_intimation_no
  );

  v_after := jsonb_build_object(
    'reg_number', v_new_reg,
    'insurance_policy_no', v_new_policy,
    'claim_intimation_no', v_new_claim
  );

  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);

  UPDATE public.bodyshop_repair_cards
  SET
    reg_number = v_new_reg,
    insurance_policy_no = v_new_policy,
    claim_intimation_no = v_new_claim,
    updated_at = now()
  WHERE id = p_repair_card_id;

  -- Keep linked reception entry in sync when Car No changes so future reception edits do not revert it.
  IF coalesce(p_update_reg, false)
     AND v_card.reception_entry_id IS NOT NULL
     AND coalesce(v_card.reg_number, '') IS DISTINCT FROM coalesce(v_new_reg, '')
  THEN
    UPDATE public.service_reception_entries
    SET reg_number = v_new_reg
    WHERE id = v_card.reception_entry_id;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      actor_id,
      action,
      resource_type,
      resource_id,
      details
    ) VALUES (
      auth.uid(),
      'tmi_claim_status_manual_correction',
      'bodyshop_repair_card',
      p_repair_card_id::text,
      jsonb_build_object(
        'source', 'import_tmi_claim_status',
        'tmi_record_id', p_tmi_record_id,
        'note', nullif(btrim(p_note), ''),
        'updated_fields', array_remove(ARRAY[
          CASE WHEN coalesce(p_update_reg, false) THEN 'reg_number' END,
          CASE WHEN coalesce(p_update_policy, false) THEN 'insurance_policy_no' END,
          CASE WHEN coalesce(p_update_claim, false) THEN 'claim_intimation_no' END
        ], NULL),
        'before', v_before,
        'after', v_after
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'repair_card_id', p_repair_card_id,
    'reg_number', v_new_reg,
    'insurance_policy_no', v_new_policy,
    'claim_intimation_no', v_new_claim,
    'before', v_before,
    'after', v_after
  );
END;
$$;

COMMENT ON FUNCTION public.correct_bodyshop_record_from_tmi(integer, text, boolean, text, boolean, text, boolean, bigint, text) IS
  'DBL-0364: Audited manual correction of Car No, Policy No, and/or Claim No on bodyshop_repair_cards (and linked reception reg_number) from the TMI Claim Status mismatch review.';

-- ---------------------------------------------------------------------------
-- 7. Function ACLs
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.tmi_claim_status_can_view() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tmi_claim_status_can_view() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.tmi_claim_status_can_manage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tmi_claim_status_can_manage() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.tmi_clean_token(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tmi_clean_token(text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.tmi_normalize_policy_no(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tmi_normalize_policy_no(text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.tmi_is_our_workshop(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tmi_is_our_workshop(text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.apply_tmi_claim_status_import(uuid, text, text, text, jsonb, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_tmi_claim_status_import(uuid, text, text, text, jsonb, text, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_tmi_claim_status_mismatches(text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_tmi_claim_status_mismatches(text, boolean, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.correct_bodyshop_record_from_tmi(integer, text, boolean, text, boolean, text, boolean, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_bodyshop_record_from_tmi(integer, text, boolean, text, boolean, text, boolean, bigint, text) TO authenticated, service_role;
