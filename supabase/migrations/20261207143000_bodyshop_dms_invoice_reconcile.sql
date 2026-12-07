-- DBL-0159 — DMS invoice reconciliation for bodyshop settlements.
-- Auto-fill invoice number/date/amount only on empty billing; flag needs_accounts_review when
-- DMS disagrees with established invoice identity or when DO / posted lines exist.

CREATE OR REPLACE FUNCTION public.bodyshop_settlement_financial_lock(p_repair_card_id integer)
RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    SET row_security TO 'off'
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.bodyshop_settlements s
      JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
     WHERE s.repair_card_id = p_repair_card_id
       AND (
         COALESCE(s.do_amount, c.do_amount, 0) > 0
         OR lower(btrim(COALESCE(s.do_status, c.do_status, ''))) = 'received'
         OR EXISTS (
           SELECT 1
             FROM public.bodyshop_settlement_lines l
            WHERE l.repair_card_id = p_repair_card_id
              AND NOT l.is_reversed
              AND l.line_type <> 'reversal'
         )
       )
  );
$$;

COMMENT ON FUNCTION public.bodyshop_settlement_financial_lock(integer) IS
  'True when DO liability or any active settlement line exists; blocks auto DMS invoice overwrite.';

CREATE OR REPLACE FUNCTION public.flag_bodyshop_dms_invoice_conflict(p_repair_card_id integer)
RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    SET row_security TO 'off'
AS $$
DECLARE
  v_job text;
  v_dms numeric;
BEGIN
  IF NOT public.bodyshop_settlement_can_view(p_repair_card_id) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  PERFORM public._bodyshop_ensure_settlement(p_repair_card_id);

  SELECT upper(btrim(c.job_card_no)) INTO v_job
    FROM public.bodyshop_repair_cards c
   WHERE c.id = p_repair_card_id;

  SELECT d.total_invoice_amount INTO v_dms
    FROM public.psf_revenue_dms d
   WHERE upper(btrim(d.job_card_number)) = v_job
     AND COALESCE(d.invoice_status, '') <> 'Cancelled'
   ORDER BY d.invoice_date DESC NULLS LAST, d.updated_at DESC NULLS LAST
   LIMIT 1;

  UPDATE public.bodyshop_settlements s
     SET needs_accounts_review = true,
         invoice_dms_amount_at_save = COALESCE(v_dms, s.invoice_dms_amount_at_save),
         updated_at = now()
   WHERE s.repair_card_id = p_repair_card_id;
END;
$$;

REVOKE ALL ON FUNCTION public.flag_bodyshop_dms_invoice_conflict(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.flag_bodyshop_dms_invoice_conflict(integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reconcile_bodyshop_invoice_from_dms(p_job_card_nos text[] DEFAULT NULL)
RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    SET row_security TO 'off'
AS $$
DECLARE
  v_jc text;
  v_card_id integer;
  v_lock boolean;
  v_dms record;
  v_inv_no text;
  v_inv_amt numeric;
  v_applied integer := 0;
  v_flagged integer := 0;
  v_skipped integer := 0;
BEGIN
  FOR v_card_id, v_jc, v_inv_no, v_inv_amt IN
    SELECT c.id,
           upper(btrim(c.job_card_no)),
           nullif(btrim(s.invoice_number), ''),
           s.invoice_amount
      FROM public.bodyshop_repair_cards c
      LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
     WHERE COALESCE(c.overall_status, 'active') <> 'cancelled'
       AND NULLIF(btrim(c.job_card_no), '') IS NOT NULL
       AND (
         p_job_card_nos IS NULL
         OR upper(btrim(c.job_card_no)) = ANY (
           SELECT upper(btrim(x)) FROM unnest(p_job_card_nos) AS t(x) WHERE NULLIF(btrim(x), '') IS NOT NULL
         )
       )
  LOOP
    SELECT d.invoice_number,
           d.invoice_date,
           d.total_invoice_amount,
           d.account
      INTO v_dms
      FROM public.psf_revenue_dms d
     WHERE upper(btrim(d.job_card_number)) = v_jc
       AND COALESCE(d.invoice_status, '') <> 'Cancelled'
       AND NULLIF(btrim(d.invoice_number), '') IS NOT NULL
       AND d.total_invoice_amount IS NOT NULL
     ORDER BY d.invoice_date DESC NULLS LAST, d.updated_at DESC NULLS LAST
     LIMIT 1;

    IF NOT FOUND THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    PERFORM public._bodyshop_ensure_settlement(v_card_id);
    v_lock := public.bodyshop_settlement_financial_lock(v_card_id);

    SELECT nullif(btrim(s.invoice_number), ''), s.invoice_amount
      INTO v_inv_no, v_inv_amt
      FROM public.bodyshop_settlements s
     WHERE s.repair_card_id = v_card_id;

    IF v_lock
       OR (
         v_inv_no IS NOT NULL
         AND upper(btrim(v_inv_no)) IS DISTINCT FROM upper(btrim(v_dms.invoice_number))
       )
       OR (
         v_inv_no IS NOT NULL
         AND v_inv_amt IS NOT NULL
         AND abs(v_inv_amt - v_dms.total_invoice_amount) > 0.5
       ) THEN
      UPDATE public.bodyshop_settlements s
         SET needs_accounts_review = true,
             invoice_dms_amount_at_save = COALESCE(v_dms.total_invoice_amount, s.invoice_dms_amount_at_save),
             updated_at = now()
       WHERE s.repair_card_id = v_card_id;
      v_flagged := v_flagged + 1;
      CONTINUE;
    END IF;

    IF v_inv_no IS NOT NULL
       AND upper(btrim(v_inv_no)) = upper(btrim(v_dms.invoice_number))
       AND v_inv_amt IS NOT NULL
       AND abs(v_inv_amt - v_dms.total_invoice_amount) <= 0.5 THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    UPDATE public.bodyshop_settlements s
       SET invoice_number = v_dms.invoice_number,
           invoice_date = v_dms.invoice_date,
           invoice_amount = v_dms.total_invoice_amount,
           invoice_account = COALESCE(NULLIF(btrim(s.invoice_account), ''), NULLIF(btrim(v_dms.account), '')),
           invoice_source = 'psf_revenue_dms',
           invoice_dms_amount_at_save = v_dms.total_invoice_amount,
           invoice_amount_variance_reason = NULL,
           needs_accounts_review = false,
           updated_at = now()
     WHERE s.repair_card_id = v_card_id;

    PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
    UPDATE public.bodyshop_repair_cards c
       SET billed_amount = v_dms.total_invoice_amount,
           parts_entry_status = 'billed',
           updated_at = now()
     WHERE c.id = v_card_id
       AND NOT public.bodyshop_billing_recorded_for_waiver(c.billed_amount, c.parts_entry_status);

    PERFORM public.recalc_bodyshop_settlement(
      (SELECT id FROM public.bodyshop_settlements WHERE repair_card_id = v_card_id LIMIT 1)
    );

    v_applied := v_applied + 1;
  END LOOP;

  RETURN jsonb_build_object('applied', v_applied, 'flagged', v_flagged, 'skipped', v_skipped);
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_bodyshop_invoice_from_dms(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reconcile_bodyshop_invoice_from_dms(text[]) TO service_role;

COMMENT ON FUNCTION public.reconcile_bodyshop_invoice_from_dms(text[]) IS
  'Fill empty bodyshop invoice fields from latest live DMS per JC; flag conflicts when DO/lines exist or invoice identity differs.';

CREATE OR REPLACE FUNCTION public.trg_sync_bodyshop_invoice_account_from_dms()
RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    SET row_security TO 'off'
AS $$
DECLARE
  v_jcs text[];
BEGIN
  SELECT array_agg(DISTINCT upper(btrim(n.job_card_number)))
    INTO v_jcs
    FROM new_rows n
   WHERE NULLIF(btrim(n.job_card_number), '') IS NOT NULL;

  IF v_jcs IS NOT NULL THEN
    PERFORM public.sync_bodyshop_invoice_account_from_dms(v_jcs);
    PERFORM public.reconcile_bodyshop_invoice_from_dms(v_jcs);
  END IF;
  RETURN NULL;
END;
$$;

-- One-time backfill for all active repair cards (eligible only; conflicts flagged).
SELECT public.reconcile_bodyshop_invoice_from_dms(NULL);