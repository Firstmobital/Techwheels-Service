-- DBL-0163 — Backfill claim_intimation_no only when VISOF import + mail recon support import claim,
-- or card claim is a zero placeholder. Excludes ambiguous "both in recon" and no-signal rows.

CREATE OR REPLACE FUNCTION public._bodyshop_claim_is_placeholder(p_claim text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT
    public._bodyshop_clean_visof_token(p_claim) IS NULL
    OR public.normalize_insurance_claim_no(p_claim) ~ '^0+$';
$$;

CREATE OR REPLACE FUNCTION public.apply_bodyshop_claim_intimation_confident_backfill(p_dry_run boolean DEFAULT true)
RETURNS TABLE (
  repair_card_id integer,
  job_card_no text,
  old_claim text,
  new_claim text,
  fix_reason text,
  applied boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_rec record;
  v_reason text;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT (
       public.is_admin()
       OR public.has_module_modify('bodyshop_repair')
       OR public.has_module_modify('bodyshop_recovery')
     ) THEN
    RAISE EXCEPTION 'permission denied: confident claim backfill requires admin or bodyshop modify'
      USING ERRCODE = '42501';
  END IF;

  FOR v_rec IN
    WITH latest_import AS (
      SELECT DISTINCT ON (btrim(i.job_card_no))
        btrim(i.job_card_no) AS job_card_no,
        public._bodyshop_clean_visof_token(i.ic_claim_number) AS import_claim
      FROM public.bodyshop_claim_intimation_import_rows i
      WHERE nullif(btrim(i.job_card_no), '') IS NOT NULL
        AND public._bodyshop_clean_visof_token(i.ic_claim_number) IS NOT NULL
      ORDER BY btrim(i.job_card_no), i.id DESC
    ),
    mismatches AS (
      SELECT
        c.id,
        c.job_card_no,
        public._bodyshop_clean_visof_token(c.claim_intimation_no) AS card_claim,
        li.import_claim
      FROM public.bodyshop_repair_cards c
      INNER JOIN latest_import li ON li.job_card_no = btrim(c.job_card_no)
      WHERE public._bodyshop_clean_visof_token(c.claim_intimation_no) IS NOT NULL
        AND public.normalize_insurance_claim_no(c.claim_intimation_no)
          IS DISTINCT FROM public.normalize_insurance_claim_no(li.import_claim)
        AND lower(btrim(coalesce(c.overall_status, 'active'))) <> 'cancelled'
    )
    SELECT
      m.id,
      m.job_card_no,
      m.card_claim,
      m.import_claim,
      CASE
        WHEN EXISTS (
          SELECT 1 FROM public.insurance_recon_events e
          WHERE e.claim_norm = public.normalize_insurance_claim_no(m.import_claim)
        )
        AND (
          public._bodyshop_claim_is_placeholder(m.card_claim)
          OR NOT EXISTS (
            SELECT 1 FROM public.insurance_recon_events e2
            WHERE e2.claim_norm = public.normalize_insurance_claim_no(m.card_claim)
          )
        ) THEN 'recon_import_only'
        WHEN public._bodyshop_claim_is_placeholder(m.card_claim) THEN 'placeholder_card'
        ELSE NULL
      END AS reason
    FROM mismatches m
  LOOP
    v_reason := v_rec.reason;
    IF v_reason IS NULL THEN
      CONTINUE;
    END IF;

    repair_card_id := v_rec.id;
    job_card_no := v_rec.job_card_no;
    old_claim := v_rec.card_claim;
    new_claim := v_rec.import_claim;
    fix_reason := v_reason;
    applied := false;

  IF NOT p_dry_run THEN
      PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
      UPDATE public.bodyshop_repair_cards c
      SET claim_intimation_no = v_rec.import_claim,
          updated_at = now()
      WHERE c.id = v_rec.id;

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
        'confident_backfill_DBL_0163',
        v_rec.job_card_no,
        v_rec.import_claim,
        true,
        'processed',
        'applied',
        v_rec.id,
        v_rec.card_claim,
        v_rec.import_claim,
        'confident backfill (' || v_reason || '): VISOF import + recon/placeholder rule',
        now()
      );

      applied := true;
    END IF;

    RETURN NEXT;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.apply_bodyshop_claim_intimation_confident_backfill(boolean) IS
  'DBL-0163: Set claim_intimation_no from latest VISOF import when mail recon supports import (not card) or card claim is placeholder.';

REVOKE ALL ON FUNCTION public.apply_bodyshop_claim_intimation_confident_backfill(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_bodyshop_claim_intimation_confident_backfill(boolean) TO authenticated, service_role;