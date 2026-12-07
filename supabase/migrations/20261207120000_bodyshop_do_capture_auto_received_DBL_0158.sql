-- DBL-0158 — Billing auto-status:
--   * invoice_amount >= 0  → parts_entry_status = billed (stage 15)
--   * do_amount >= 0       → do_status = received (stage 16)
-- Backfill historical rows where amounts were saved but statuses lagged.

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

  -- DMS amount guard
  IF p_invoice_amount IS NOT NULL THEN
    SELECT s.invoice_amount INTO v_stored FROM public.bodyshop_settlements s WHERE s.id = v_id;
    v_check := (v_stored IS DISTINCT FROM p_invoice_amount);
    IF v_check THEN
      SELECT c.job_card_no INTO v_job FROM public.bodyshop_repair_cards c WHERE c.id = p_repair_card_id;
      SELECT d.total_invoice_amount INTO v_dms
        FROM public.psf_revenue_dms d
       WHERE upper(btrim(d.job_card_number)) = upper(btrim(v_job))
         AND COALESCE(d.invoice_status, '') <> 'Cancelled'
       ORDER BY d.invoice_date DESC NULLS LAST, d.updated_at DESC NULLS LAST
       LIMIT 1;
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

-- Backfill: settlement headers
UPDATE public.bodyshop_settlements s
   SET do_status = 'received',
       updated_at = now()
 WHERE s.do_amount IS NOT NULL
   AND s.do_amount >= 0
   AND lower(btrim(COALESCE(s.do_status, ''))) IS DISTINCT FROM 'received';

-- Backfill: repair cards mirroring settlement DO (and card-only legacy rows)
UPDATE public.bodyshop_repair_cards c
   SET do_status = 'received',
       updated_at = now()
 WHERE c.do_amount IS NOT NULL
   AND c.do_amount >= 0
   AND lower(btrim(COALESCE(c.do_status, ''))) IS DISTINCT FROM 'received';

-- Backfill: parts billed when invoice / billed amount present (card or settlement header)
UPDATE public.bodyshop_repair_cards c
   SET parts_entry_status = 'billed',
       updated_at = now()
 WHERE lower(btrim(COALESCE(c.parts_entry_status, ''))) IS DISTINCT FROM 'billed'
   AND (
     (c.billed_amount IS NOT NULL AND c.billed_amount >= 0)
     OR EXISTS (
       SELECT 1 FROM public.bodyshop_settlements s
        WHERE s.repair_card_id = c.id
          AND s.invoice_amount IS NOT NULL
          AND s.invoice_amount >= 0
     )
   );

DO $backfill$
DECLARE
  v_settlement_id bigint;
  v_card_id integer;
BEGIN
  FOR v_settlement_id IN
    SELECT s.id
      FROM public.bodyshop_settlements s
     WHERE (s.do_amount IS NOT NULL AND s.do_amount >= 0)
        OR (s.invoice_amount IS NOT NULL AND s.invoice_amount >= 0)
  LOOP
    PERFORM public.recalc_bodyshop_settlement(v_settlement_id);
  END LOOP;

  FOR v_card_id IN
    SELECT DISTINCT c.id
      FROM public.bodyshop_repair_cards c
      LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
     WHERE (c.do_amount IS NOT NULL AND c.do_amount >= 0)
        OR (c.billed_amount IS NOT NULL AND c.billed_amount >= 0)
        OR (s.invoice_amount IS NOT NULL AND s.invoice_amount >= 0)
  LOOP
    PERFORM public.bodyshop_apply_operational_stage(v_card_id, NULL, 'backfill_do_capture_auto_received');
  END LOOP;
END;
$backfill$;

REVOKE ALL ON FUNCTION public.upsert_bodyshop_settlement_header(
  integer, text, text, date, numeric, numeric, numeric, text, text, numeric, text, text, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_bodyshop_settlement_header(
  integer, text, text, date, numeric, numeric, numeric, text, text, numeric, text, text, text
) TO authenticated, service_role;