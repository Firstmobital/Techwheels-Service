-- DBL-0161 — Repair Tracker KPI: claim on card vs latest VISOF import row (normalized mismatch).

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
  import_row_id bigint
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
  )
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
    li.import_row_id
  FROM public.bodyshop_repair_cards c
  INNER JOIN latest_import li ON li.job_card_no = btrim(c.job_card_no)
  WHERE public._bodyshop_clean_visof_token(c.claim_intimation_no) IS NOT NULL
    AND public.normalize_insurance_claim_no(c.claim_intimation_no)
      IS DISTINCT FROM public.normalize_insurance_claim_no(li.import_claim)
    AND lower(btrim(coalesce(c.overall_status, 'active'))) <> 'cancelled'
    AND (
      p_branch IS NULL
      OR btrim(p_branch) = ''
      OR btrim(p_branch) = 'all'
      OR c.branch = p_branch
    )
  ORDER BY c.job_card_no;
$$;

COMMENT ON FUNCTION public.list_bodyshop_claim_intimation_mismatch(text) IS
  'Repair Tracker: job cards where claim_intimation_no differs from latest import row (IC_CLAIM_NUMBER), same job_card_no.';

REVOKE ALL ON FUNCTION public.list_bodyshop_claim_intimation_mismatch(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_bodyshop_claim_intimation_mismatch(text) TO authenticated, service_role;