-- DBL-0160 — VISOF / Claim Detail Report → bodyshop_repair_cards.claim_intimation_no backfill.
-- Staging table: import narrow CSV (job card + IC claim number); each row auto-processes on INSERT.

CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_import_can_manage()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    public.is_admin()
    OR public.has_module_modify('bodyshop_repair')
    OR public.has_module_modify('bodyshop_recovery');
$$;

COMMENT ON FUNCTION public.bodyshop_claim_intimation_import_can_manage() IS
  'Admin, bodyshop_repair modify, or bodyshop_recovery modify may import claim intimation rows.';

CREATE OR REPLACE FUNCTION public._bodyshop_clean_visof_token(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT nullif(
    btrim(
      regexp_replace(
        btrim(COALESCE(p_value, '')),
        '^`+|`+$',
        '',
        'g'
      )
    ),
    ''
  );
$$;

CREATE TABLE public.bodyshop_claim_intimation_import_rows (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch_label text,
  source_filename text,
  job_card_no text NOT NULL,
  ic_claim_number text,
  vehicle_registration_no text,
  insurance_company text,
  allow_overwrite boolean NOT NULL DEFAULT false,
  import_status text NOT NULL DEFAULT 'pending',
  result_status text,
  repair_card_id integer REFERENCES public.bodyshop_repair_cards (id) ON DELETE SET NULL,
  result_message text,
  previous_claim_intimation_no text,
  applied_claim_intimation_no text,
  imported_by uuid DEFAULT auth.uid(),
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bodyshop_claim_intimation_import_import_status_check CHECK (
    import_status = ANY (ARRAY['pending'::text, 'processed'::text])
  ),
  CONSTRAINT bodyshop_claim_intimation_import_result_status_check CHECK (
    result_status IS NULL
    OR result_status = ANY (
      ARRAY[
        'applied'::text,
        'skipped_same'::text,
        'skipped_conflict'::text,
        'error_no_card'::text,
        'error_no_claim'::text,
        'error_ambiguous_reg'::text
      ]
    )
  )
);

COMMENT ON TABLE public.bodyshop_claim_intimation_import_rows IS
  'VISOF Claim Detail Report staging: map JOB_CARD_NUMBER → job_card_no, IC_CLAIM_NUMBER → ic_claim_number. Rows auto-apply on INSERT when import_status=pending.';

COMMENT ON COLUMN public.bodyshop_claim_intimation_import_rows.batch_label IS
  'Optional group id (e.g. Claim_Detail_Report_07-12-2026) for filtering in Table Editor.';

COMMENT ON COLUMN public.bodyshop_claim_intimation_import_rows.allow_overwrite IS
  'When false (default), only fills NULL/blank claim_intimation_no on the repair card.';

CREATE INDEX idx_bodyshop_claim_intimation_import_batch_created
  ON public.bodyshop_claim_intimation_import_rows (batch_label, created_at DESC);

CREATE INDEX idx_bodyshop_claim_intimation_import_job_card
  ON public.bodyshop_claim_intimation_import_rows (job_card_no);

CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_import_process_row(p_row_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_row public.bodyshop_claim_intimation_import_rows%ROWTYPE;
  v_jc text;
  v_claim text;
  v_reg text;
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_existing text;
  v_card_id integer;
  v_hit_count integer;
BEGIN
  SELECT * INTO v_row
  FROM public.bodyshop_claim_intimation_import_rows
  WHERE id = p_row_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_row.import_status <> 'pending' THEN
    RETURN;
  END IF;

  v_jc := public._bodyshop_clean_visof_token(v_row.job_card_no);
  v_claim := public._bodyshop_clean_visof_token(v_row.ic_claim_number);
  v_reg := upper(
    regexp_replace(
      btrim(COALESCE(public._bodyshop_clean_visof_token(v_row.vehicle_registration_no), '')),
      '[^0-9A-Z]',
      '',
      'g'
    )
  );

  IF v_claim IS NULL THEN
    UPDATE public.bodyshop_claim_intimation_import_rows
    SET import_status = 'processed',
        result_status = 'error_no_claim',
        result_message = 'ic_claim_number is required (VISOF IC_CLAIM_NUMBER)',
        processed_at = now()
    WHERE id = p_row_id;
    RETURN;
  END IF;

  v_card_id := NULL;

  IF v_jc IS NOT NULL THEN
    SELECT c.* INTO v_card
    FROM public.bodyshop_repair_cards c
    WHERE c.job_card_no = v_jc
    ORDER BY c.id DESC
    LIMIT 1;

    IF FOUND THEN
      v_card_id := v_card.id;
    END IF;
  END IF;

  IF v_card_id IS NULL AND v_reg <> '' AND v_reg <> '-' THEN
    SELECT count(*)::integer, min(c.id)::integer
    INTO v_hit_count, v_card_id
    FROM public.bodyshop_repair_cards c
    WHERE upper(
      regexp_replace(btrim(COALESCE(c.reg_number, '')), '[^0-9A-Z]', '', 'g')
    ) = v_reg
      AND lower(btrim(COALESCE(c.overall_status, 'active'))) <> 'cancelled';

    IF v_hit_count > 1 THEN
      UPDATE public.bodyshop_claim_intimation_import_rows
      SET import_status = 'processed',
          result_status = 'error_ambiguous_reg',
          result_message = format('registration %s matches %s repair cards', v_reg, v_hit_count),
          processed_at = now()
      WHERE id = p_row_id;
      RETURN;
    END IF;

    IF v_hit_count = 1 THEN
      SELECT c.* INTO v_card FROM public.bodyshop_repair_cards c WHERE c.id = v_card_id;
    END IF;
  END IF;

  IF v_card_id IS NULL THEN
    UPDATE public.bodyshop_claim_intimation_import_rows
    SET import_status = 'processed',
        result_status = 'error_no_card',
        result_message = COALESCE('no repair card for job_card_no ' || v_jc, 'no repair card matched'),
        processed_at = now()
    WHERE id = p_row_id;
    RETURN;
  END IF;

  v_existing := public._bodyshop_clean_visof_token(v_card.claim_intimation_no);

  IF v_existing IS NOT NULL THEN
    IF public.normalize_insurance_claim_no(v_existing) = public.normalize_insurance_claim_no(v_claim) THEN
      UPDATE public.bodyshop_claim_intimation_import_rows
      SET import_status = 'processed',
          result_status = 'skipped_same',
          repair_card_id = v_card_id,
          previous_claim_intimation_no = v_existing,
          applied_claim_intimation_no = v_existing,
          result_message = 'claim already matches (normalized)',
          processed_at = now()
      WHERE id = p_row_id;
      RETURN;
    END IF;

    IF NOT v_row.allow_overwrite THEN
      UPDATE public.bodyshop_claim_intimation_import_rows
      SET import_status = 'processed',
          result_status = 'skipped_conflict',
          repair_card_id = v_card_id,
          previous_claim_intimation_no = v_existing,
          result_message = 'card has a different claim; set allow_overwrite=true to replace',
          processed_at = now()
      WHERE id = p_row_id;
      RETURN;
    END IF;
  END IF;

  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);

  UPDATE public.bodyshop_repair_cards
  SET claim_intimation_no = v_claim,
      updated_at = now()
  WHERE id = v_card_id;

  UPDATE public.bodyshop_claim_intimation_import_rows
  SET import_status = 'processed',
      result_status = 'applied',
      repair_card_id = v_card_id,
      previous_claim_intimation_no = v_existing,
      applied_claim_intimation_no = v_claim,
      result_message = CASE
        WHEN v_existing IS NULL THEN 'filled blank claim_intimation_no'
        ELSE 'overwrote existing claim_intimation_no'
      END,
      processed_at = now()
  WHERE id = p_row_id;
END;
$$;

COMMENT ON FUNCTION public.bodyshop_claim_intimation_import_process_row(bigint) IS
  'DBL-0160: Apply one staging row to bodyshop_repair_cards.claim_intimation_no (empty-only unless allow_overwrite).';

CREATE OR REPLACE FUNCTION public.bodyshop_claim_intimation_import_row_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.import_status = 'pending' THEN
    PERFORM public.bodyshop_claim_intimation_import_process_row(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_bodyshop_claim_intimation_import_apply
  AFTER INSERT OR UPDATE OF job_card_no, ic_claim_number, vehicle_registration_no, allow_overwrite, import_status
  ON public.bodyshop_claim_intimation_import_rows
  FOR EACH ROW
  EXECUTE FUNCTION public.bodyshop_claim_intimation_import_row_trigger();

CREATE OR REPLACE VIEW public.bodyshop_claim_intimation_import_batch_summary AS
SELECT
  COALESCE(batch_label, '(no label)') AS batch_label,
  count(*)::integer AS total_rows,
  count(*) FILTER (WHERE result_status = 'applied')::integer AS applied,
  count(*) FILTER (WHERE result_status = 'skipped_same')::integer AS skipped_same,
  count(*) FILTER (WHERE result_status = 'skipped_conflict')::integer AS skipped_conflict,
  count(*) FILTER (WHERE result_status LIKE 'error_%')::integer AS errors,
  max(processed_at) AS last_processed_at
FROM public.bodyshop_claim_intimation_import_rows
GROUP BY COALESCE(batch_label, '(no label)')
ORDER BY max(processed_at) DESC NULLS LAST;

COMMENT ON VIEW public.bodyshop_claim_intimation_import_batch_summary IS
  'Roll-up of VISOF claim intimation import results per batch_label.';

ALTER TABLE public.bodyshop_claim_intimation_import_rows ENABLE ROW LEVEL SECURITY;

CREATE POLICY bodyshop_claim_intimation_import_select
  ON public.bodyshop_claim_intimation_import_rows
  FOR SELECT TO authenticated
  USING (public.bodyshop_claim_intimation_import_can_manage());

CREATE POLICY bodyshop_claim_intimation_import_insert
  ON public.bodyshop_claim_intimation_import_rows
  FOR INSERT TO authenticated
  WITH CHECK (public.bodyshop_claim_intimation_import_can_manage());

CREATE POLICY bodyshop_claim_intimation_import_update
  ON public.bodyshop_claim_intimation_import_rows
  FOR UPDATE TO authenticated
  USING (public.bodyshop_claim_intimation_import_can_manage())
  WITH CHECK (public.bodyshop_claim_intimation_import_can_manage());

REVOKE ALL ON public.bodyshop_claim_intimation_import_rows FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE ON public.bodyshop_claim_intimation_import_rows TO authenticated;
GRANT ALL ON public.bodyshop_claim_intimation_import_rows TO service_role;

GRANT SELECT ON public.bodyshop_claim_intimation_import_batch_summary TO authenticated;
GRANT SELECT ON public.bodyshop_claim_intimation_import_batch_summary TO service_role;

REVOKE ALL ON FUNCTION public.bodyshop_claim_intimation_import_process_row(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_intimation_import_process_row(bigint) TO service_role;

REVOKE ALL ON FUNCTION public.bodyshop_claim_intimation_import_can_manage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_claim_intimation_import_can_manage() TO authenticated, service_role;