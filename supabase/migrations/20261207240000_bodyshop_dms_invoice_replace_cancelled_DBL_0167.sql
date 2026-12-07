-- DBL-0167 — DMS invoice sync: replace cancelled/revise amount when DMS-sourced and no financial lock.
-- Preserves DO, payer, settlement lines. Ambiguous or locked → needs_accounts_review.

CREATE OR REPLACE FUNCTION public.bodyshop_count_live_dms_invoices(p_job_card_no text)
RETURNS integer
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT count(DISTINCT upper(btrim(d.invoice_number)))::integer
  FROM public.psf_revenue_dms d
  WHERE upper(btrim(d.job_card_number)) = upper(btrim(p_job_card_no))
    AND NOT public._bodyshop_dms_invoice_is_cancelled(d.invoice_status)
    AND NULLIF(btrim(d.invoice_number), '') IS NOT NULL
    AND d.total_invoice_amount IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_dms_invoice_is_live(p_job_card_no text, p_invoice_number text)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.psf_revenue_dms d
    WHERE upper(btrim(d.job_card_number)) = upper(btrim(p_job_card_no))
      AND upper(btrim(d.invoice_number)) = upper(btrim(p_invoice_number))
      AND NOT public._bodyshop_dms_invoice_is_cancelled(d.invoice_status)
  );
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_dms_invoice_is_cancelled_only(p_job_card_no text, p_invoice_number text)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT
    EXISTS (
      SELECT 1
      FROM public.psf_revenue_dms d
      WHERE upper(btrim(d.job_card_number)) = upper(btrim(p_job_card_no))
        AND upper(btrim(d.invoice_number)) = upper(btrim(p_invoice_number))
        AND public._bodyshop_dms_invoice_is_cancelled(d.invoice_status)
    )
    AND NOT public.bodyshop_dms_invoice_is_live(p_job_card_no, p_invoice_number);
$$;

CREATE OR REPLACE FUNCTION public._bodyshop_apply_live_dms_invoice(
  p_repair_card_id integer,
  p_invoice_number text,
  p_invoice_date date,
  p_total_invoice_amount numeric,
  p_account text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  UPDATE public.bodyshop_settlements s
     SET invoice_number = p_invoice_number,
         invoice_date = p_invoice_date,
         invoice_amount = p_total_invoice_amount,
         invoice_account = COALESCE(NULLIF(btrim(s.invoice_account), ''), NULLIF(btrim(p_account), '')),
         invoice_source = 'psf_revenue_dms',
         invoice_dms_amount_at_save = p_total_invoice_amount,
         invoice_amount_variance_reason = NULL,
         needs_accounts_review = false,
         updated_at = now()
   WHERE s.repair_card_id = p_repair_card_id;

  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  UPDATE public.bodyshop_repair_cards c
     SET billed_amount = p_total_invoice_amount,
         parts_entry_status = 'billed',
         updated_at = now()
   WHERE c.id = p_repair_card_id
     AND NOT public.bodyshop_billing_recorded_for_waiver(c.billed_amount, c.parts_entry_status);

  PERFORM public.recalc_bodyshop_settlement(
    (SELECT id FROM public.bodyshop_settlements WHERE repair_card_id = p_repair_card_id LIMIT 1)
  );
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
         AND public.bodyshop_dms_invoice_is_cancelled_only(v_jc, v_inv_no) THEN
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

CREATE OR REPLACE FUNCTION public.reconcile_bodyshop_invoice_from_dms_for_card(p_repair_card_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_jc text;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT (
       public.bodyshop_settlement_can_modify(p_repair_card_id)
       OR public.bodyshop_settlement_can_capture_billing(p_repair_card_id)
     ) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT NULLIF(btrim(c.job_card_no), '')
    INTO v_jc
    FROM public.bodyshop_repair_cards c
   WHERE c.id = p_repair_card_id;

  IF v_jc IS NULL THEN
    RETURN jsonb_build_object('applied', 0, 'replaced', 0, 'revised_amount', 0, 'flagged', 0, 'skipped', 1);
  END IF;

  RETURN public.reconcile_bodyshop_invoice_from_dms(ARRAY[v_jc]);
END;
$$;

COMMENT ON FUNCTION public.reconcile_bodyshop_invoice_from_dms(text[]) IS
  'Sync settlement invoice from latest live DMS per JC: fill empty, replace cancelled-only invoice, revise DMS-sourced amount; flag lock/ambiguous/manual.';

COMMENT ON FUNCTION public.reconcile_bodyshop_invoice_from_dms_for_card(integer) IS
  'UI entry: same reconcile rules for one repair card (authenticated bodyshop billing modify).';

REVOKE ALL ON FUNCTION public.reconcile_bodyshop_invoice_from_dms_for_card(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_bodyshop_invoice_from_dms_for_card(integer) TO authenticated, service_role;

-- Align manual-save DMS guard with latest live (non-cancelled) invoice helper.
CREATE OR REPLACE FUNCTION public.upsert_bodyshop_settlement_header(
  p_repair_card_id integer,
  p_parts_entry_status text DEFAULT NULL::text,
  p_invoice_number text DEFAULT NULL::text,
  p_invoice_date date DEFAULT NULL::date,
  p_invoice_amount numeric DEFAULT NULL::numeric,
  p_invoice_labour_amount numeric DEFAULT NULL::numeric,
  p_invoice_spares_amount numeric DEFAULT NULL::numeric,
  p_invoice_account text DEFAULT NULL::text,
  p_invoice_source text DEFAULT NULL::text,
  p_do_amount numeric DEFAULT NULL::numeric,
  p_do_status text DEFAULT NULL::text,
  p_do_reference text DEFAULT NULL::text,
  p_invoice_amount_reason text DEFAULT NULL::text
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    SET row_security TO 'off'
AS $$
DECLARE
  v_id bigint;
  v_actor text;
  v_job text;
  v_stored numeric;
  v_dms numeric;
  v_reason text := nullif(btrim(COALESCE(p_invoice_amount_reason, '')), '');
  v_check boolean := false;
  v_differs boolean := false;
  v_existing_do_amt numeric;
  v_existing_do_st text;
  v_existing_inv_amt numeric;
  v_existing_parts_st text;
  v_do_amt numeric;
  v_do_st text;
  v_inv_amt numeric;
  v_parts_st text;
BEGIN
  IF NOT public.bodyshop_settlement_can_capture_billing(p_repair_card_id) THEN
    RAISE EXCEPTION 'permission denied: requires bodyshop_repair modify or EDP role'
      USING ERRCODE = '42501';
  END IF;

  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  v_id := public._bodyshop_ensure_settlement(p_repair_card_id);

  SELECT s.do_amount, s.do_status, s.invoice_amount, c.parts_entry_status
    INTO v_existing_do_amt, v_existing_do_st, v_existing_inv_amt, v_existing_parts_st
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
   WHERE s.id = v_id;

  v_inv_amt := COALESCE(p_invoice_amount, v_existing_inv_amt);
  v_parts_st := COALESCE(p_parts_entry_status, v_existing_parts_st, 'pending');
  IF v_inv_amt IS NOT NULL AND v_inv_amt >= 0 THEN
    v_parts_st := 'billed';
  END IF;

  v_do_amt := COALESCE(p_do_amount, v_existing_do_amt);
  v_do_st := COALESCE(p_do_status, v_existing_do_st, 'pending');

  IF v_do_amt IS NOT NULL AND v_do_amt >= 0 THEN
    v_do_st := 'received';
  END IF;

  IF lower(btrim(v_do_st)) = 'received' AND v_do_amt IS NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.bodyshop_repair_cards c
      WHERE c.id = p_repair_card_id AND c.do_amount IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'DO Amount is required when DO Status is Received'
        USING ERRCODE = '23514';
    END IF;
    SELECT c.do_amount INTO v_do_amt
      FROM public.bodyshop_repair_cards c
     WHERE c.id = p_repair_card_id;
    IF v_do_amt IS NOT NULL AND v_do_amt >= 0 THEN
      v_do_st := 'received';
    END IF;
  END IF;

  IF p_invoice_amount IS NOT NULL THEN
    SELECT s.invoice_amount INTO v_stored FROM public.bodyshop_settlements s WHERE s.id = v_id;
    v_check := (v_stored IS DISTINCT FROM p_invoice_amount);
    IF v_check THEN
      SELECT c.job_card_no INTO v_job FROM public.bodyshop_repair_cards c WHERE c.id = p_repair_card_id;
      SELECT d.total_invoice_amount INTO v_dms
        FROM public.bodyshop_latest_live_dms_invoice(v_job) d;
      v_differs := (v_dms IS NOT NULL AND abs(p_invoice_amount - v_dms) > 0.5);
      IF v_differs AND v_reason IS NULL THEN
        RAISE EXCEPTION 'Invoice amount % differs from the DMS invoice amount %. Enter the reason for the difference to save.',
          to_char(p_invoice_amount, 'FM999G999G990D00'), to_char(v_dms, 'FM999G999G990D00')
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  UPDATE public.bodyshop_settlements
     SET invoice_number = COALESCE(p_invoice_number, invoice_number),
         invoice_date = COALESCE(p_invoice_date, invoice_date),
         invoice_amount = COALESCE(p_invoice_amount, invoice_amount),
         invoice_labour_amount = COALESCE(p_invoice_labour_amount, invoice_labour_amount),
         invoice_spares_amount = COALESCE(p_invoice_spares_amount, invoice_spares_amount),
         invoice_account = COALESCE(p_invoice_account, invoice_account),
         invoice_source = COALESCE(p_invoice_source, invoice_source),
         invoice_amount_variance_reason = CASE
           WHEN v_check AND v_differs THEN v_reason
           WHEN v_check THEN NULL
           ELSE invoice_amount_variance_reason END,
         invoice_dms_amount_at_save = CASE
           WHEN v_check THEN v_dms
           ELSE invoice_dms_amount_at_save END,
         do_amount = COALESCE(p_do_amount, do_amount),
         do_status = v_do_st,
         do_reference = COALESCE(p_do_reference, do_reference),
         updated_by = v_actor,
         updated_at = now()
   WHERE id = v_id;

  UPDATE public.bodyshop_repair_cards
     SET parts_entry_status = v_parts_st,
         updated_at = now()
   WHERE id = p_repair_card_id;

  PERFORM public.recalc_bodyshop_settlement(v_id);
  RETURN public.get_bodyshop_settlement(p_repair_card_id);
END;
$$;

SELECT public.reconcile_bodyshop_invoice_from_dms(NULL);