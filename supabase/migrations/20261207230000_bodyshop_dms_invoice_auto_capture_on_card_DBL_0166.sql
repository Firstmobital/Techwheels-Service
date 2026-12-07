-- DBL-0166 — Auto-capture settlement invoice no/amount (+ billed_amount) from live DMS per job card.
-- Fires when psf_revenue_dms changes (existing trigger) and when a repair card gets/links a job card.
-- Uses NOT _bodyshop_dms_invoice_is_cancelled (non-cancelled DMS rows only).

CREATE OR REPLACE FUNCTION public.bodyshop_latest_live_dms_invoice(p_job_card_no text)
RETURNS TABLE (
  invoice_number text,
  invoice_date date,
  total_invoice_amount numeric,
  account text
)
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT
    d.invoice_number,
    d.invoice_date,
    d.total_invoice_amount,
    d.account
  FROM public.psf_revenue_dms d
  WHERE upper(btrim(d.job_card_number)) = upper(btrim(p_job_card_no))
    AND NOT public._bodyshop_dms_invoice_is_cancelled(d.invoice_status)
    AND NULLIF(btrim(d.invoice_number), '') IS NOT NULL
    AND d.total_invoice_amount IS NOT NULL
  ORDER BY d.invoice_date DESC NULLS LAST, d.updated_at DESC NULLS LAST
  LIMIT 1;
$$;

COMMENT ON FUNCTION public.bodyshop_latest_live_dms_invoice(text) IS
  'Latest non-cancelled psf_revenue_dms invoice row for a job card (invoice no + amount required).';

REVOKE ALL ON FUNCTION public.bodyshop_latest_live_dms_invoice(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_latest_live_dms_invoice(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.flag_bodyshop_dms_invoice_conflict(p_repair_card_id integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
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
    FROM public.bodyshop_latest_live_dms_invoice(v_job) d;

  UPDATE public.bodyshop_settlements s
     SET needs_accounts_review = true,
         invoice_dms_amount_at_save = COALESCE(v_dms, s.invoice_dms_amount_at_save),
         updated_at = now()
   WHERE s.repair_card_id = p_repair_card_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_bodyshop_invoice_account_from_dms(p_job_card_nos text[] DEFAULT NULL::text[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_updated integer := 0;
BEGIN
  WITH latest AS (
    SELECT DISTINCT ON (upper(btrim(p.job_card_number)))
      upper(btrim(p.job_card_number)) AS jc,
      NULLIF(btrim(p.account), '') AS account
    FROM public.psf_revenue_dms p
    WHERE NOT public._bodyshop_dms_invoice_is_cancelled(p.invoice_status)
      AND (
        p_job_card_nos IS NULL
        OR upper(btrim(p.job_card_number)) IN (
          SELECT upper(btrim(x))
          FROM unnest(p_job_card_nos) AS u(x)
          WHERE NULLIF(btrim(x), '') IS NOT NULL
        )
      )
    ORDER BY
      upper(btrim(p.job_card_number)),
      p.invoice_date DESC NULLS LAST,
      p.updated_at DESC NULLS LAST
  ),
  upd AS (
    UPDATE public.bodyshop_settlements s
       SET invoice_account = latest.account,
           invoice_source = COALESCE(s.invoice_source, 'psf_revenue_dms'),
           updated_at = now()
      FROM latest
     WHERE upper(btrim(s.job_card_no)) = latest.jc
       AND NULLIF(btrim(s.invoice_account), '') IS NULL
       AND latest.account IS NOT NULL
    RETURNING s.id
  )
  SELECT count(*)::integer INTO v_updated FROM upd;

  RETURN v_updated;
END;
$$;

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
      FROM public.bodyshop_latest_live_dms_invoice(v_jc) d;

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

CREATE OR REPLACE FUNCTION public.trg_reconcile_bodyshop_invoice_on_repair_card()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_jc text;
BEGIN
  v_jc := NULLIF(btrim(NEW.job_card_no), '');
  IF v_jc IS NULL THEN
    RETURN NEW;
  END IF;
  IF lower(btrim(COALESCE(NEW.overall_status, 'active'))) = 'cancelled' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT'
     OR NEW.job_card_no IS DISTINCT FROM OLD.job_card_no
     OR COALESCE(NEW.overall_status, 'active') IS DISTINCT FROM COALESCE(OLD.overall_status, 'active') THEN
    PERFORM public.reconcile_bodyshop_invoice_from_dms(ARRAY[v_jc]);
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.trg_reconcile_bodyshop_invoice_on_repair_card() IS
  'When a non-cancelled repair card gets a job card, pull invoice no/amount from live DMS if settlement billing is still empty.';

DROP TRIGGER IF EXISTS trg_reconcile_bodyshop_invoice_on_repair_card_jc ON public.bodyshop_repair_cards;

CREATE TRIGGER trg_reconcile_bodyshop_invoice_on_repair_card_jc
  AFTER INSERT OR UPDATE OF job_card_no, overall_status
  ON public.bodyshop_repair_cards
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_reconcile_bodyshop_invoice_on_repair_card();

REVOKE ALL ON FUNCTION public.trg_reconcile_bodyshop_invoice_on_repair_card() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.trg_reconcile_bodyshop_invoice_on_repair_card() TO service_role;