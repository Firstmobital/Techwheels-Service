-- DBL-0165 — Claim Missmatch KPI: exclude cash/FOC repair cards (no IC claim intimation).

DROP FUNCTION IF EXISTS public.list_bodyshop_claim_intimation_mismatch(text);

CREATE OR REPLACE FUNCTION public.list_bodyshop_claim_intimation_mismatch(p_branch text DEFAULT NULL::text)
RETURNS TABLE (
  repair_card_id integer,
  job_card_no text,
  reg_number text,
  customer_name text,
  branch text,
  sa_name text,
  card_claim text,
  import_claim text,
  batch_label text,
  import_result_status text,
  import_row_id bigint,
  issue_type text,
  recon_on_import boolean,
  recon_on_card boolean,
  recon_flag text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  WITH latest_import AS (
    SELECT DISTINCT ON (btrim(i.job_card_no))
      i.id AS import_row_id,
      btrim(i.job_card_no) AS job_card_no,
      public._bodyshop_clean_visof_token(i.ic_claim_number) AS import_claim,
      i.batch_label,
      i.result_status
    FROM public.bodyshop_claim_intimation_import_rows i
    WHERE nullif(btrim(i.job_card_no), '') IS NOT NULL
      AND public._bodyshop_clean_visof_token(i.ic_claim_number) IS NOT NULL
    ORDER BY btrim(i.job_card_no), i.id DESC
  ),
  candidates AS (
    SELECT
      c.id AS repair_card_id,
      c.job_card_no,
      c.reg_number,
      c.customer_name,
      c.branch,
      c.sa_name,
      public._bodyshop_clean_visof_token(c.claim_intimation_no) AS card_claim,
      li.import_claim,
      li.batch_label,
      li.result_status AS import_result_status,
      li.import_row_id,
      public._bodyshop_claim_is_placeholder(c.claim_intimation_no) AS card_is_placeholder
    FROM public.bodyshop_repair_cards c
    LEFT JOIN latest_import li ON li.job_card_no = btrim(c.job_card_no)
    WHERE nullif(btrim(c.job_card_no), '') IS NOT NULL
      AND lower(btrim(coalesce(c.overall_status, 'active'))) <> 'cancelled'
      AND lower(btrim(coalesce(c.customer_type, ''))) NOT IN ('cash', 'foc')
      AND (
        p_branch IS NULL
        OR btrim(p_branch) = ''
        OR btrim(p_branch) = 'all'
        OR c.branch = p_branch
      )
  ),
  flagged AS (
    SELECT
      c.*,
      CASE
        WHEN NOT c.card_is_placeholder
          AND c.card_claim IS NOT NULL
          AND c.import_claim IS NOT NULL
          AND public.normalize_insurance_claim_no(c.card_claim)
            IS DISTINCT FROM public.normalize_insurance_claim_no(c.import_claim)
        THEN 'values_differ'
        WHEN c.card_is_placeholder
        THEN 'missing_on_card'
        ELSE NULL
      END AS issue_type
    FROM candidates c
  )
  SELECT
    f.repair_card_id,
    f.job_card_no,
    f.reg_number,
    f.customer_name,
    f.branch,
    f.sa_name,
    f.card_claim,
    f.import_claim,
    f.batch_label,
    f.import_result_status,
    f.import_row_id,
    f.issue_type,
    EXISTS (
      SELECT 1
      FROM public.insurance_recon_events e
      WHERE f.import_claim IS NOT NULL
        AND e.claim_norm = public.normalize_insurance_claim_no(f.import_claim)
    ) AS recon_on_import,
    EXISTS (
      SELECT 1
      FROM public.insurance_recon_events e
      WHERE f.card_claim IS NOT NULL
        AND NOT f.card_is_placeholder
        AND e.claim_norm = public.normalize_insurance_claim_no(f.card_claim)
    ) AS recon_on_card,
    CASE
      WHEN EXISTS (
        SELECT 1 FROM public.insurance_recon_events e
        WHERE f.import_claim IS NOT NULL
          AND e.claim_norm = public.normalize_insurance_claim_no(f.import_claim)
      )
      AND EXISTS (
        SELECT 1 FROM public.insurance_recon_events e
        WHERE f.card_claim IS NOT NULL
          AND NOT f.card_is_placeholder
          AND e.claim_norm = public.normalize_insurance_claim_no(f.card_claim)
      ) THEN 'both_in_recon'
      WHEN EXISTS (
        SELECT 1 FROM public.insurance_recon_events e
        WHERE f.import_claim IS NOT NULL
          AND e.claim_norm = public.normalize_insurance_claim_no(f.import_claim)
      ) THEN 'import_only'
      WHEN EXISTS (
        SELECT 1 FROM public.insurance_recon_events e
        WHERE f.card_claim IS NOT NULL
          AND NOT f.card_is_placeholder
          AND e.claim_norm = public.normalize_insurance_claim_no(f.card_claim)
      ) THEN 'card_only'
      ELSE 'no_recon'
    END AS recon_flag
  FROM flagged f
  WHERE f.issue_type IS NOT NULL
  ORDER BY f.issue_type, f.job_card_no;
$$;

COMMENT ON FUNCTION public.list_bodyshop_claim_intimation_mismatch(text) IS
  'Repair Tracker Claim Missmatch: insurance job cards only (excludes cash/FOC); values_differ or missing_on_card; recon flags.';

REVOKE ALL ON FUNCTION public.list_bodyshop_claim_intimation_mismatch(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_bodyshop_claim_intimation_mismatch(text) TO authenticated, service_role;