-- DBL-0309: a card made with "Create from DMS" starts at Delivery order (insurance) or Collect payment (cash / FOC).
-- The car is repaired and invoiced, so steps 1-7 are skipped (nothing is filled in for them), the invoice
-- comes from DMS, DO and payment stay empty for Accounts, and the customer gets no message.
-- Existing cards are not touched. Rollback: supabase/sql_checks/rollback/bodyshop_dms_card_starts_at_do_rollback_DBL_0309.sql
BEGIN;

-- Who pays, from the bill-to name on the invoice. NULL = DMS does not say.
CREATE OR REPLACE FUNCTION public.bodyshop_dms_bill_to_payment_type(p_account text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT CASE
    WHEN public._bodyshop_dms_bill_to_is_insurer(p_account) OR public._bodyshop_dms_bill_to_is_unmapped_insurer(p_account) THEN 'insurance'
    WHEN public._bodyshop_dms_bill_to_is_retail_selfpay(p_account) THEN 'cash'
  END
$function$;
REVOKE ALL ON FUNCTION public.bodyshop_dms_bill_to_payment_type(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_dms_bill_to_payment_type(text) TO service_role;

-- For the "Create from DMS" form: the invoice the card will get. No row = no live invoice.
CREATE OR REPLACE FUNCTION public.bodyshop_dms_card_preview(p_job_card_number text)
RETURNS TABLE(invoice_number text, invoice_date date, invoice_amount numeric, bill_to text, payment_type text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT (public.is_admin() OR ((public.has_module_modify('reception') OR public.has_module_modify('bodyshop_repair'))
      AND public.dealer_code_in_scope(public.my_dealer_code()))) THEN
    RAISE EXCEPTION 'permission denied: requires reception or bodyshop_repair modify' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT d.invoice_number, d.invoice_date, d.total_invoice_amount, d.account, public.bodyshop_dms_bill_to_payment_type(d.account)
    FROM public.bodyshop_latest_live_dms_invoice(p_job_card_number) d;
END $function$;
REVOKE ALL ON FUNCTION public.bodyshop_dms_card_preview(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_dms_card_preview(text) TO authenticated, service_role;

-- The card itself is inserted by the reception trigger; this gives it its start step and who pays.
-- "a0" sorts before aa_bodyshop_payment_type_sync and zz_bodyshop_step_sync, which keep these values.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_dms_import()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v jsonb := nullif(current_setting('bodyshop.dms_import', true), '')::jsonb;
BEGIN
  IF v IS NULL THEN RETURN NEW; END IF;
  NEW.step := (v->>'step')::smallint;
  NEW.payment_type := v->>'payment_type';
  NEW.customer_group := v->>'customer_group';
  NEW.insurance_company := coalesce(NEW.insurance_company, v->>'insurance_company');
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS a0_bodyshop_dms_import ON public.bodyshop_repair_cards;
CREATE TRIGGER a0_bodyshop_dms_import BEFORE INSERT ON public.bodyshop_repair_cards
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_dms_import();

-- Same as DBL-0269 plus the first check.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_customer_msg_card()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_ins boolean := coalesce(NEW.payment_type, 'insurance') = 'insurance';
  v_old smallint;
  s public.bodyshop_settlements;
BEGIN
  -- DBL-0309: card made from a DMS invoice, the car was repaired long ago
  IF coalesce(current_setting('bodyshop.dms_import', true), '') <> '' THEN RETURN NULL; END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM public.bodyshop_queue_customer_message(NEW.id, 'received');
    RETURN NULL;
  END IF;

  v_old := coalesce(OLD.step, 0);
  IF NEW.step IS NOT NULL AND NEW.step > v_old THEN          -- forward only; a move back sends nothing
    IF NEW.step = 2 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'estimate_started');
    ELSIF NEW.step = 3 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'insurer_informed');
    ELSIF NEW.step = 4 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'survey');
    END IF;

    IF v_ins AND v_old < 5 AND NEW.step >= 5 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'approved',
        jsonb_build_object('customer_share', NEW.customer_told_share_amount, 'approved_amount', NEW.insurance_approved_amount));
    END IF;

    -- DBL-0269: step 6 is now re-inspection (insurance), step 7 the invoice
    IF NEW.step = 6 AND v_ins THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'reinspection');
    END IF;

    IF NEW.step = 7 THEN
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'invoice_started');
    END IF;

    IF v_ins AND v_old < 8 AND NEW.step = 8 THEN
      SELECT * INTO s FROM public.bodyshop_settlements WHERE repair_card_id = NEW.id;
      PERFORM public.bodyshop_queue_customer_message(NEW.id, 'invoice_done',
        jsonb_build_object('invoice_amount', s.invoice_amount));
    END IF;

    IF NEW.step = 9 AND v_old < 9 THEN
      IF v_ins THEN
        SELECT * INTO s FROM public.bodyshop_settlements WHERE repair_card_id = NEW.id;
        PERFORM public.bodyshop_queue_customer_message(NEW.id, 'do_received',
          -- unknown share stays null: the message then says the advisor will tell the amount
          jsonb_build_object('customer_due', CASE WHEN s.customer_remaining_amount IS NULL THEN NULL
                                                  ELSE greatest(s.customer_remaining_amount, 0) END,
                             'do_amount', s.do_amount, 'invoice_amount', s.invoice_amount));
      ELSE
        PERFORM public.bodyshop_queue_customer_message(NEW.id, 'ready');
      END IF;
    END IF;
  END IF;

  IF NEW.payment_type = 'cash' AND coalesce(OLD.estimated_amount, 0) = 0 AND coalesce(NEW.estimated_amount, 0) > 0 THEN
    PERFORM public.bodyshop_queue_customer_message(NEW.id, 'estimate', jsonb_build_object('amount', NEW.estimated_amount));
  END IF;
  RETURN NULL;
END $function$;

-- Two new optional parameters, so the old signature goes (else calls would be ambiguous).
DROP FUNCTION IF EXISTS public.bodyshop_bootstrap_visit_from_dms_gap(text, text, text, text, text, text, text, text, date, text, text, text);
CREATE OR REPLACE FUNCTION public.bodyshop_bootstrap_visit_from_dms_gap(
  p_reg_number text,
  p_job_card_number text,
  p_model text,
  p_sa_employee_code text,
  p_owner_name text,
  p_owner_phone text,
  p_source text,
  p_branch text DEFAULT NULL,
  p_received_date date DEFAULT NULL,
  p_dms_invoice_number text DEFAULT NULL,
  p_remark text DEFAULT NULL,
  p_portal text DEFAULT NULL,
  p_payment_type text DEFAULT NULL,
  p_customer_group text DEFAULT NULL
)
RETURNS TABLE (
  reception_entry_id bigint,
  repair_card_id integer,
  job_card_no text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
DECLARE
  v_actor uuid;
  v_dealer text;
  v_reg text;
  v_jc text;
  v_sa_code text;
  v_sa_name text;
  v_portal text;
  v_reception_id bigint;
  v_card_id integer;
  v_received_at timestamptz;
  v_remark text;
  v_pay text;
  v_group text;
  v_inv record;
  v_insurer text;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;

  v_dealer := public.my_dealer_code();

  IF NOT (
    public.is_admin()
    OR (
      (public.has_module_modify('reception') OR public.has_module_modify('bodyshop_repair'))
      AND public.dealer_code_in_scope(v_dealer)
    )
  ) THEN
    RAISE EXCEPTION 'permission denied: requires reception or bodyshop_repair modify'
      USING ERRCODE = '42501';
  END IF;

  v_reg := upper(btrim(coalesce(p_reg_number, '')));
  v_jc := upper(btrim(coalesce(p_job_card_number, '')));
  v_sa_code := upper(btrim(coalesce(p_sa_employee_code, '')));
  v_portal := NULLIF(upper(btrim(coalesce(p_portal, ''))), '');
  v_remark := btrim(coalesce(p_remark, ''));

  IF v_reg = '' THEN
    RAISE EXCEPTION 'registration number is required' USING ERRCODE = '22023';
  END IF;
  IF v_jc = '' THEN
    RAISE EXCEPTION 'job card number is required' USING ERRCODE = '22023';
  END IF;
  IF NULLIF(btrim(coalesce(p_model, '')), '') IS NULL THEN
    RAISE EXCEPTION 'model is required' USING ERRCODE = '22023';
  END IF;
  IF v_sa_code = '' THEN
    RAISE EXCEPTION 'sa employee code is required' USING ERRCODE = '22023';
  END IF;
  IF NULLIF(btrim(coalesce(p_owner_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'owner name is required' USING ERRCODE = '22023';
  END IF;
  IF p_owner_phone IS NULL OR btrim(p_owner_phone) !~ '^[0-9]{10}$' THEN
    RAISE EXCEPTION 'owner phone must be exactly 10 digits' USING ERRCODE = '22023';
  END IF;
  IF NULLIF(btrim(coalesce(p_source, '')), '') IS NULL THEN
    RAISE EXCEPTION 'source is required' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_remark) < 3 THEN
    RAISE EXCEPTION 'remark is required (min 3 characters)' USING ERRCODE = '22023';
  END IF;
  IF v_portal IS NOT NULL AND v_portal NOT IN ('EV', 'PV') THEN
    RAISE EXCEPTION 'portal must be EV or PV' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('bodyshop_dms_import:' || v_jc, 0));   -- two people, same car

  IF EXISTS (
    SELECT 1
      FROM public.bodyshop_repair_cards c
     WHERE c.overall_status <> 'cancelled'
       AND upper(btrim(c.job_card_no)) = v_jc
  ) THEN
    RAISE EXCEPTION 'a live repair card already exists for job card %', v_jc
      USING ERRCODE = '23505';
  END IF;

  -- The repair is over and invoiced: the card starts at the money steps, so the invoice must be there.
  SELECT * INTO v_inv FROM public.bodyshop_latest_live_dms_invoice(v_jc);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DMS has no live invoice for job card %. Use Start intake instead.', v_jc USING ERRCODE = 'P0002';
  END IF;

  v_pay := coalesce(nullif(lower(btrim(coalesce(p_payment_type, ''))), ''), public.bodyshop_dms_bill_to_payment_type(v_inv.account));
  IF v_pay IS NULL THEN
    RAISE EXCEPTION 'DMS does not say who pays this invoice. Choose insurance or cash.' USING ERRCODE = '22023';
  END IF;
  IF v_pay NOT IN ('insurance', 'cash', 'foc') THEN
    RAISE EXCEPTION 'payment type must be insurance, cash or foc' USING ERRCODE = '22023';
  END IF;
  v_group := coalesce(nullif(lower(btrim(coalesce(p_customer_group, ''))), ''), 'individual');
  IF v_group NOT IN ('individual', 'firm') THEN
    RAISE EXCEPTION 'customer must be individual or firm' USING ERRCODE = '22023';
  END IF;
  IF v_pay = 'insurance' THEN
    SELECT s.display_name INTO v_insurer FROM public.settings_insurance_companies s
     WHERE s.id = public.resolve_settings_insurance_company_id(public.bodyshop_insurer_strip_co(v_inv.account));
  END IF;

  SELECT em.employee_name
    INTO v_sa_name
    FROM public.employee_master em
   WHERE em.employee_code = v_sa_code;

  IF NOT FOUND OR NULLIF(btrim(coalesce(v_sa_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'employee code % not found', v_sa_code
      USING ERRCODE = 'P0002';
  END IF;

  v_received_at := CASE
    WHEN p_received_date IS NOT NULL THEN
      ((p_received_date::text || ' 00:00:00')::timestamp AT TIME ZONE 'Asia/Kolkata')
    ELSE
      now()
  END;

  -- Read by a0_bodyshop_dms_import (start step, who pays) and trg_bodyshop_customer_msg_card (no messages).
  PERFORM set_config('bodyshop.dms_import', jsonb_build_object(
    'step', CASE WHEN v_pay = 'insurance' THEN 8 ELSE 9 END,
    'payment_type', v_pay, 'customer_group', v_group, 'insurance_company', v_insurer)::text, true);
  -- "manual": the stage sync that follows the invoice must not move the step
  PERFORM set_config('bodyshop.step_manual', '1', true);
  PERFORM set_config('bodyshop.step_move_source', 'system', true);
  PERFORM set_config('bodyshop.step_move_reason', 'Made from DMS (invoice ' || v_inv.invoice_number || ')', true);

  INSERT INTO public.service_reception_entries (
    reg_number,
    model,
    service_type,
    sa_employee_code,
    sa_name,
    sa_display_name,
    owner_name,
    owner_phone,
    source,
    jc_number,
    branch,
    portal,
    dealer_code
  ) VALUES (
    v_reg,
    NULLIF(btrim(p_model), ''),
    'Accident',
    v_sa_code,
    v_sa_name,
    v_sa_name,
    NULLIF(btrim(p_owner_name), ''),
    btrim(p_owner_phone),
    NULLIF(btrim(p_source), ''),
    v_jc,
    NULLIF(btrim(coalesce(p_branch, '')), ''),
    v_portal,
    v_dealer
  )
  RETURNING id INTO v_reception_id;

  SELECT c.id
    INTO v_card_id
    FROM public.bodyshop_repair_cards c
   WHERE c.reception_entry_id = v_reception_id
   ORDER BY c.id DESC
   LIMIT 1;

  IF v_card_id IS NULL THEN
    INSERT INTO public.bodyshop_repair_cards (
      reception_entry_id,
      job_card_no,
      reg_number,
      customer_name,
      customer_phone,
      branch,
      sa_employee_code,
      sa_name,
      current_stage,
      current_stage_name,
      overall_status,
      received_at
    ) VALUES (
      v_reception_id,
      v_jc,
      v_reg,
      NULLIF(btrim(p_owner_name), ''),
      btrim(p_owner_phone),
      NULLIF(btrim(coalesce(p_branch, '')), ''),
      v_sa_code,
      v_sa_name,
      1,
      'Vehicle Receiving',
      'active',
      v_received_at
    )
    RETURNING id INTO v_card_id;
  ELSE
    UPDATE public.bodyshop_repair_cards
    SET
      job_card_no = v_jc,
      reg_number = v_reg,
      customer_name = NULLIF(btrim(p_owner_name), ''),
      customer_phone = btrim(p_owner_phone),
      branch = NULLIF(btrim(coalesce(p_branch, '')), ''),
      sa_employee_code = v_sa_code,
      sa_name = v_sa_name,
      received_at = v_received_at,
      updated_at = now()
    WHERE id = v_card_id;
  END IF;

  PERFORM set_config('bodyshop.dms_import', '', true);
  PERFORM set_config('bodyshop.step_manual', '0', true);
  PERFORM set_config('bodyshop.step_move_source', '', true);
  PERFORM set_config('bodyshop.step_move_reason', '', true);

  IF NOT EXISTS (
    SELECT 1 FROM public.bodyshop_repair_cards c
      JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
     WHERE c.id = v_card_id AND c.step = CASE WHEN v_pay = 'insurance' THEN 8 ELSE 9 END
       AND s.invoice_number = v_inv.invoice_number
  ) THEN
    RAISE EXCEPTION 'The DMS invoice could not be put on the card for job card %. Nothing was created.', v_jc;
  END IF;

  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (
    v_actor,
    'bodyshop_dms_gap_bootstrap',
    'bodyshop_repair_card',
    v_card_id::text,
    jsonb_build_object(
      'reception_entry_id', v_reception_id,
      'job_card_no', v_jc,
      'reg_number', v_reg,
      'dms_invoice_number', NULLIF(btrim(coalesce(p_dms_invoice_number, '')), ''),
      'received_date', p_received_date,
      'remark', v_remark,
      'payment_type', v_pay,
      'live_invoice_number', v_inv.invoice_number,
      'source_flow', 'tracker_dms_gap'
    )
  );

  reception_entry_id := v_reception_id;
  repair_card_id := v_card_id;
  job_card_no := v_jc;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.bodyshop_bootstrap_visit_from_dms_gap(text, text, text, text, text, text, text, text, date, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_bootstrap_visit_from_dms_gap(text, text, text, text, text, text, text, text, date, text, text, text, text, text) TO authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
