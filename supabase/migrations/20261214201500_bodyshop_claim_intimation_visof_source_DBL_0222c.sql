-- DBL-0222c — Optional VISOF source-of-truth overwrite for bulk claim apply (conflicts only when flagged).

DROP FUNCTION IF EXISTS public.apply_bodyshop_claim_intimation_from_import_for_cards(integer[], boolean);

CREATE OR REPLACE FUNCTION public.apply_bodyshop_claim_intimation_from_import_for_cards(
  p_repair_card_ids integer[],
  p_dry_run boolean DEFAULT true,
  p_force_visof_source boolean DEFAULT false
)
RETURNS TABLE (
  repair_card_id integer,
  job_card_no text,
  outcome text,
  old_claim text,
  new_claim text,
  detail text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card_id integer;
  v_jc text;
  v_card_claim text;
  v_import_claim text;
  v_reason text;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT (
       public.is_admin()
       OR public.has_module_modify('bodyshop_repair')
       OR public.has_module_modify('bodyshop_recovery')
     ) THEN
    RAISE EXCEPTION 'permission denied: claim intimation bulk apply requires admin or bodyshop modify'
      USING ERRCODE = '42501';
  END IF;

  IF p_repair_card_ids IS NULL OR cardinality(p_repair_card_ids) = 0 THEN
    RETURN;
  END IF;

  FOR v_card_id IN
    SELECT DISTINCT u.id
    FROM unnest(p_repair_card_ids) AS u(id)
    WHERE u.id IS NOT NULL
    ORDER BY u.id
  LOOP
    repair_card_id := v_card_id;
    job_card_no := NULL;
    outcome := 'skipped_no_card';
    old_claim := NULL;
    new_claim := NULL;
    detail := NULL;
    v_jc := NULL;
    v_card_claim := NULL;
    v_import_claim := NULL;
    v_reason := NULL;

    SELECT
      btrim(c.job_card_no),
      public._bodyshop_clean_visof_token(c.claim_intimation_no)
    INTO v_jc, v_card_claim
    FROM public.bodyshop_repair_cards c
    WHERE c.id = v_card_id
      AND lower(btrim(coalesce(c.overall_status, 'active'))) <> 'cancelled';

    IF v_jc IS NULL THEN
      detail := 'repair card missing or cancelled';
      RETURN NEXT;
      CONTINUE;
    END IF;

    job_card_no := v_jc;

    SELECT public._bodyshop_clean_visof_token(i.ic_claim_number)
    INTO v_import_claim
    FROM public.bodyshop_claim_intimation_import_rows i
    WHERE btrim(i.job_card_no) = v_jc
      AND public._bodyshop_clean_visof_token(i.ic_claim_number) IS NOT NULL
    ORDER BY i.id DESC
    LIMIT 1;

    IF v_import_claim IS NULL THEN
      outcome := 'skipped_no_import';
      detail := 'no VISOF import row for this job card — upload Claim Detail Report first';
      old_claim := v_card_claim;
      RETURN NEXT;
      CONTINUE;
    END IF;

    old_claim := v_card_claim;
    new_claim := v_import_claim;

    IF v_card_claim IS NULL THEN
      v_reason := 'filled_empty';
    ELSIF public.normalize_insurance_claim_no(v_card_claim) = public.normalize_insurance_claim_no(v_import_claim) THEN
      outcome := 'skipped_same';
      detail := 'claim already matches (normalized)';
      RETURN NEXT;
      CONTINUE;
    ELSIF p_force_visof_source THEN
      v_reason := 'visof_source_of_truth';
    ELSIF EXISTS (
      SELECT 1 FROM public.insurance_recon_events e
      WHERE e.claim_norm = public.normalize_insurance_claim_no(v_import_claim)
    )
    AND (
      public._bodyshop_claim_is_placeholder(v_card_claim)
      OR NOT EXISTS (
        SELECT 1 FROM public.insurance_recon_events e2
        WHERE e2.claim_norm = public.normalize_insurance_claim_no(v_card_claim)
      )
    ) THEN
      v_reason := 'confident_recon_import';
    ELSIF public._bodyshop_claim_is_placeholder(v_card_claim) THEN
      v_reason := 'confident_placeholder';
    ELSE
      outcome := 'skipped_conflict';
      detail := 'workshop claim differs from VISOF — use force VISOF source to overwrite';
      RETURN NEXT;
      CONTINUE;
    END IF;

    outcome := CASE
      WHEN v_reason = 'filled_empty' THEN 'applied_empty'
      WHEN v_reason = 'visof_source_of_truth' THEN 'applied_overwrite'
      ELSE 'applied_confident'
    END;
    detail := v_reason;

    IF NOT p_dry_run THEN
      PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);

      UPDATE public.bodyshop_repair_cards c
      SET claim_intimation_no = v_import_claim,
          updated_at = now()
      WHERE c.id = v_card_id;

      INSERT INTO public.bodyshop_claim_intimation_import_rows (
        batch_label,
        job_card_no,
        ic_claim_number,
        allow_overwrite,
        import_status,
        result_status,
        repair_card_id,
        previous_claim_intimation_no,
        applied_claim_intimation_no,
        result_message,
        processed_at
      ) VALUES (
        CASE WHEN p_force_visof_source AND v_reason = 'visof_source_of_truth' THEN
          'issues_bulk_visof_source_DBL_0222c'
        ELSE
          'issues_bulk_apply_DBL_0222'
        END,
        v_jc,
        v_import_claim,
        true,
        'processed',
        'applied',
        v_card_id,
        v_card_claim,
        v_import_claim,
        'Issues bulk apply (' || v_reason || ')',
        now()
      );
    END IF;

    RETURN NEXT;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.apply_bodyshop_claim_intimation_from_import_for_cards(integer[], boolean, boolean) IS
  'DBL-0222: Apply latest VISOF ic_claim_number per repair card. p_force_visof_source overwrites workshop claim when VISOF differs.';

REVOKE ALL ON FUNCTION public.apply_bodyshop_claim_intimation_from_import_for_cards(integer[], boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_bodyshop_claim_intimation_from_import_for_cards(integer[], boolean, boolean) TO authenticated, service_role;