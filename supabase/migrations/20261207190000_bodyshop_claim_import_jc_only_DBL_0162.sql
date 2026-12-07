-- DBL-0162 — Claim import: match repair cards by job_card_no only (one JC → one claim).
-- Registration may map to many job cards / claims; do not use reg for backfill.

COMMENT ON COLUMN public.bodyshop_claim_intimation_import_rows.vehicle_registration_no IS
  'Audit only (VISOF VEHICLE_REGISTRATION_NO). Not used to match repair cards — one reg can have many JCs.';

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
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_existing text;
  v_card_id integer;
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

  IF v_claim IS NULL THEN
    UPDATE public.bodyshop_claim_intimation_import_rows
    SET import_status = 'processed',
        result_status = 'error_no_claim',
        result_message = 'ic_claim_number is required (VISOF IC_CLAIM_NUMBER)',
        processed_at = now()
    WHERE id = p_row_id;
    RETURN;
  END IF;

  IF v_jc IS NULL OR v_jc = '-' THEN
    UPDATE public.bodyshop_claim_intimation_import_rows
    SET import_status = 'processed',
        result_status = 'error_no_card',
        result_message = 'job_card_no is required — match is by job card only (one reg can have many JCs)',
        processed_at = now()
    WHERE id = p_row_id;
    RETURN;
  END IF;

  SELECT c.* INTO v_card
  FROM public.bodyshop_repair_cards c
  WHERE c.job_card_no = v_jc
  ORDER BY c.id DESC
  LIMIT 1;

  IF NOT FOUND THEN
    UPDATE public.bodyshop_claim_intimation_import_rows
    SET import_status = 'processed',
        result_status = 'error_no_card',
        result_message = 'no repair card for job_card_no ' || v_jc,
        processed_at = now()
    WHERE id = p_row_id;
    RETURN;
  END IF;

  v_card_id := v_card.id;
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

COMMENT ON FUNCTION public.list_bodyshop_claim_intimation_mismatch(text) IS
  'Repair Tracker: per job_card_no only — card claim vs latest VISOF import (one JC has one claim; reg may repeat across JCs).';

DROP TRIGGER IF EXISTS trg_bodyshop_claim_intimation_import_apply ON public.bodyshop_claim_intimation_import_rows;

CREATE TRIGGER trg_bodyshop_claim_intimation_import_apply
  AFTER INSERT OR UPDATE OF job_card_no, ic_claim_number, allow_overwrite, import_status
  ON public.bodyshop_claim_intimation_import_rows
  FOR EACH ROW
  EXECUTE FUNCTION public.bodyshop_claim_intimation_import_row_trigger();