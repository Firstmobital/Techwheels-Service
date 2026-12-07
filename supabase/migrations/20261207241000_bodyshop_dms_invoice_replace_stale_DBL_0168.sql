-- DBL-0168 — Also replace DMS-sourced invoice when card invoice is not live in DMS and exactly one live invoice exists.

CREATE OR REPLACE FUNCTION public.reconcile_bodyshop_invoice_from_dms(p_job_card_nos text[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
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
  v_source text;
  v_dms_sourced boolean;
  v_live_count integer;
  v_applied integer := 0;
  v_flagged integer := 0;
  v_skipped integer := 0;
  v_replaced integer := 0;
  v_revised integer := 0;
BEGIN
  FOR v_card_id, v_jc IN
    SELECT c.id, upper(btrim(c.job_card_no))
      FROM public.bodyshop_repair_cards c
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
      FROM public.bodyshop_latest_live_dms_invoice(v_jc) d;

    IF NOT FOUND THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    PERFORM public._bodyshop_ensure_settlement(v_card_id);
    v_lock := public.bodyshop_settlement_financial_lock(v_card_id);

    SELECT nullif(btrim(s.invoice_number), ''),
           s.invoice_amount,
           nullif(btrim(s.invoice_source), '')
      INTO v_inv_no, v_inv_amt, v_source
      FROM public.bodyshop_settlements s
     WHERE s.repair_card_id = v_card_id;

    v_dms_sourced := lower(coalesce(v_source, '')) = 'psf_revenue_dms';

    IF v_inv_no IS NOT NULL
       AND upper(btrim(v_inv_no)) = upper(btrim(v_dms.invoice_number))
       AND v_inv_amt IS NOT NULL
       AND abs(v_inv_amt - v_dms.total_invoice_amount) <= 0.5 THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    IF v_inv_no IS NULL AND (v_inv_amt IS NULL OR v_inv_amt = 0) THEN
      IF v_lock THEN
        UPDATE public.bodyshop_settlements s
           SET needs_accounts_review = true,
               invoice_dms_amount_at_save = COALESCE(v_dms.total_invoice_amount, s.invoice_dms_amount_at_save),
               updated_at = now()
         WHERE s.repair_card_id = v_card_id;
        v_flagged := v_flagged + 1;
        CONTINUE;
      END IF;

      PERFORM public._bodyshop_apply_live_dms_invoice(
        v_card_id, v_dms.invoice_number, v_dms.invoice_date, v_dms.total_invoice_amount, v_dms.account
      );
      v_applied := v_applied + 1;
      CONTINUE;
    END IF;

    IF v_lock OR NOT v_dms_sourced THEN
      UPDATE public.bodyshop_settlements s
         SET needs_accounts_review = true,
             invoice_dms_amount_at_save = COALESCE(v_dms.total_invoice_amount, s.invoice_dms_amount_at_save),
             updated_at = now()
       WHERE s.repair_card_id = v_card_id;
      v_flagged := v_flagged + 1;
      CONTINUE;
    END IF;

    IF upper(btrim(v_inv_no)) = upper(btrim(v_dms.invoice_number))
       AND v_inv_amt IS NOT NULL
       AND abs(v_inv_amt - v_dms.total_invoice_amount) > 0.5 THEN
      PERFORM public._bodyshop_apply_live_dms_invoice(
        v_card_id, v_dms.invoice_number, v_dms.invoice_date, v_dms.total_invoice_amount, v_dms.account
      );
      v_revised := v_revised + 1;
      CONTINUE;
    END IF;

    IF upper(btrim(v_inv_no)) IS DISTINCT FROM upper(btrim(v_dms.invoice_number)) THEN
      v_live_count := public.bodyshop_count_live_dms_invoices(v_jc);
      IF v_live_count = 1
         AND (
           public.bodyshop_dms_invoice_is_cancelled_only(v_jc, v_inv_no)
           OR NOT public.bodyshop_dms_invoice_is_live(v_jc, v_inv_no)
         ) THEN
        PERFORM public._bodyshop_apply_live_dms_invoice(
          v_card_id, v_dms.invoice_number, v_dms.invoice_date, v_dms.total_invoice_amount, v_dms.account
        );
        v_replaced := v_replaced + 1;
        CONTINUE;
      END IF;

      UPDATE public.bodyshop_settlements s
         SET needs_accounts_review = true,
             invoice_dms_amount_at_save = COALESCE(v_dms.total_invoice_amount, s.invoice_dms_amount_at_save),
             updated_at = now()
       WHERE s.repair_card_id = v_card_id;
      v_flagged := v_flagged + 1;
      CONTINUE;
    END IF;

    v_skipped := v_skipped + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'applied', v_applied,
    'replaced', v_replaced,
    'revised_amount', v_revised,
    'flagged', v_flagged,
    'skipped', v_skipped
  );
END;
$$;

SELECT public.reconcile_bodyshop_invoice_from_dms(NULL);