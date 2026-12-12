-- Accounts desk v2 — Phase 2b: RPCs for the new process
--
-- Every money / process write goes through these SECURITY DEFINER functions. Each checks
-- permissions with the existing helpers and writes accounts_audit_log rows.
--
--   Accounts users (is_admin() OR has_module_modify('accounts')):
--     accounts_capture_payment, accounts_void_payment_line, accounts_request_credit,
--     accounts_issue_gatepass, accounts_print_gatepass, accounts_log_followup
--   SA (is_admin() OR has_module_modify('service_advisor')): accounts_set_no_charge
--   accounts_credit_approve: accounts_decide_credit, accounts_revoke_credit, accounts_cancel_gatepass
--   accounts_credit_senior:  over-limit decisions, accounts_set_credit_limit, accounts_set_customer
--   accounts_override:       capture more than billed (with a reason)
--   admin:                   accounts_update_settings
--
-- The old RPCs used by the current screens keep working on top of the new rules:
-- add/update/delete_accounts_mechanical_payment (update/delete now void), issue_accounts_mechanical_gatepass
-- (one active gatepass per JC; a second call returns the same number), set_accounts_mechanical_keep_on_credit
-- (revoke only; new credit goes through request + approval). keep_on_credit* columns are mirrored
-- from accounts_credit_requests so existing readers (customer app) stay correct.

-- ── Small internal helpers ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_require_modify()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF NOT public.accounts_can_modify() THEN
    RAISE EXCEPTION 'permission denied: requires Accounts modify' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_today()
RETURNS date
LANGUAGE sql
STABLE
AS $$
  SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date;
$$;

CREATE OR REPLACE FUNCTION public.accounts_status_json(p_reception_entry_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT to_jsonb(s) FROM public.accounts_row_status_internal(p_reception_entry_id) s;
$$;

CREATE OR REPLACE FUNCTION public.accounts_line_json(l public.accounts_mechanical_payment_lines)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'id', l.id, 'reception_entry_id', l.reception_entry_id, 'mechanical_invoice_id', l.mechanical_invoice_id,
    'amount', l.amount, 'payment_mode', l.payment_mode, 'reference', l.reference, 'remark', l.remark,
    'payment_received_date', l.payment_received_date, 'voucher_no', l.voucher_no,
    'posted_by', l.posted_by, 'posted_at', l.posted_at, 'captured_by', l.captured_by,
    'override_reason', l.override_reason, 'legacy_mode', l.legacy_mode,
    'voided_at', l.voided_at, 'voided_by', l.voided_by, 'voided_by_name', l.voided_by_name, 'void_reason', l.void_reason
  );
$$;

-- Normalise a mode coming from the app (old screens still send bank / other).
CREATE OR REPLACE FUNCTION public.accounts_normalize_mode(p_mode text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE lower(btrim(COALESCE(p_mode, '')))
           WHEN 'bank' THEN 'neft'
           WHEN 'other' THEN 'legacy'
           ELSE lower(btrim(COALESCE(p_mode, '')))
         END;
$$;

-- ── Credit limit check (used by the request, the preview and the queue) ─────
-- needs_senior when: the customer type has no limit, or open credit + this amount > limit,
-- or the expected date is beyond max_days, or the job card has no usable owner phone.
-- "Open credit" = amounts of the customer's other requested / approved requests.
CREATE OR REPLACE FUNCTION public.accounts_credit_check_internal(
  p_reception_entry_id bigint,
  p_amount numeric,
  p_expected_date date,
  p_exclude_request_id bigint DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_phone text;
  v_customer public.accounts_customers%ROWTYPE;
  v_type public.accounts_customer_type := 'individual';
  v_limit public.accounts_credit_limits%ROWTYPE;
  v_existing numeric := 0;
  v_after numeric;
  v_reasons text[] := ARRAY[]::text[];
  v_days integer;
BEGIN
  SELECT public.cash_book_normalize_mobile(e.owner_phone) INTO v_phone
    FROM public.service_reception_entries e WHERE e.id = p_reception_entry_id;
  IF v_phone IS NOT NULL THEN
    SELECT * INTO v_customer FROM public.accounts_customers WHERE phone = v_phone;
    IF FOUND THEN
      v_type := v_customer.customer_type;
      SELECT COALESCE(sum(r.amount), 0) INTO v_existing
        FROM public.accounts_credit_requests r
       WHERE r.customer_id = v_customer.id
         AND r.status IN ('requested', 'approved')
         AND r.reception_entry_id <> p_reception_entry_id
         AND (p_exclude_request_id IS NULL OR r.id <> p_exclude_request_id);
    END IF;
  ELSE
    v_reasons := array_append(v_reasons, 'no_customer_phone');
  END IF;

  SELECT * INTO v_limit FROM public.accounts_credit_limits WHERE customer_type = v_type;
  v_after := v_existing + COALESCE(p_amount, 0);
  v_days := CASE WHEN p_expected_date IS NULL THEN NULL ELSE p_expected_date - public.accounts_today() END;

  IF v_limit.limit_amount IS NULL THEN
    v_reasons := array_append(v_reasons, 'no_limit_set');
  ELSIF v_after > v_limit.limit_amount THEN
    v_reasons := array_append(v_reasons, 'over_limit');
  END IF;
  IF v_limit.max_days IS NOT NULL AND v_days IS NOT NULL AND v_days > v_limit.max_days THEN
    v_reasons := array_append(v_reasons, 'beyond_max_days');
  END IF;

  RETURN jsonb_build_object(
    'customer_id', v_customer.id,
    'customer_name', v_customer.display_name,
    'customer_phone', v_phone,
    'customer_type', v_type,
    'limit_amount', v_limit.limit_amount,
    'max_days', v_limit.max_days,
    'already_on_credit', round(v_existing, 2),
    'this_request', round(COALESCE(p_amount, 0), 2),
    'after_request', round(v_after, 2),
    'days_to_expected', v_days,
    'within_limit', v_limit.limit_amount IS NOT NULL AND v_after <= v_limit.limit_amount,
    'needs_senior', cardinality(v_reasons) > 0,
    'senior_reasons', to_jsonb(v_reasons)
  );
END;
$$;

-- Preview for the credit request form.
CREATE OR REPLACE FUNCTION public.accounts_credit_check(p_reception_entry_id bigint, p_amount numeric, p_expected_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  RETURN public.accounts_credit_check_internal(p_reception_entry_id, p_amount, p_expected_date, NULL);
END;
$$;

-- ── Old keep_on_credit columns mirror the credit requests ───────────────────
CREATE OR REPLACE FUNCTION public.accounts_trg_mirror_keep_on_credit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF NEW.is_legacy THEN
    RETURN NULL;  -- migrated rows came from these columns
  END IF;
  IF NEW.status = 'approved' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved') THEN
    UPDATE public.accounts_mechanical_invoices
       SET keep_on_credit = true,
           keep_on_credit_reason = NEW.note,
           keep_on_credit_approved_by = NEW.decided_by_name,
           keep_on_credit_approved_at = NEW.decided_at,
           keep_on_credit_revoked_by = NULL,
           keep_on_credit_revoked_at = NULL,
           updated_at = now()
     WHERE reception_entry_id = NEW.reception_entry_id;
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'approved' AND NEW.status IN ('revoked', 'closed') THEN
    UPDATE public.accounts_mechanical_invoices
       SET keep_on_credit = false,
           keep_on_credit_revoked_by = COALESCE(NEW.revoked_by_name, 'system (' || NEW.status || ')'),
           keep_on_credit_revoked_at = COALESCE(NEW.revoked_at, NEW.closed_at, clock_timestamp()),
           updated_at = now()
     WHERE reception_entry_id = NEW.reception_entry_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER trg_accounts_mirror_keep_on_credit
  AFTER INSERT OR UPDATE OF status ON public.accounts_credit_requests
  FOR EACH ROW EXECUTE FUNCTION public.accounts_trg_mirror_keep_on_credit();

-- ── Capture payment ─────────────────────────────────────────────────────────
-- p_lines: [{"mode":"cash|upi|card|neft|cheque","amount":1234.5,"reference":"UTR…","payment_received_date":"2026-12-14","remark":"…"}]
-- Reference required for upi / card / neft / cheque; ignored for cash. Date defaults to today (IST).
-- Blocks received > billed unless the caller has accounts_override and gives p_override_reason.
-- If afterwards 0 < gap ≤ round-off limit, books a round_off line for what is still uncovered.
-- An empty p_lines only books that round-off (for a gap that is already within the limit).
CREATE OR REPLACE FUNCTION public.accounts_capture_payment(
  p_reception_entry_id bigint,
  p_lines jsonb,
  p_override_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_inv public.accounts_mechanical_invoices%ROWTYPE;
  v_st record;
  v_line jsonb;
  v_mode text;
  v_amount numeric;
  v_ref text;
  v_date date;
  v_total numeric := 0;
  v_received numeric;
  v_round numeric;
  v_after numeric;
  v_override text := NULLIF(btrim(COALESCE(p_override_reason, '')), '');
  v_eff date;
  v_actor_email text;
  v_new public.accounts_mechanical_payment_lines%ROWTYPE;
  v_ids bigint[] := ARRAY[]::bigint[];
  v_last_date date;
  v_lim numeric;
  v_uncovered numeric;
  v_idx integer := 0;
BEGIN
  PERFORM public.accounts_require_modify();

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'p_lines must be a JSON array' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_inv FROM public.accounts_mechanical_invoices
   WHERE reception_entry_id = p_reception_entry_id FOR UPDATE;
  IF NOT FOUND OR v_inv.billed_amount IS NULL THEN
    RAISE EXCEPTION 'capture invoice number and billed amount first' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_st FROM public.accounts_row_status_internal(p_reception_entry_id);
  IF v_st.status = 'no_charge' THEN
    RAISE EXCEPTION 'job card is No charge (%); nothing to collect', v_inv.no_charge_reason USING ERRCODE = '23514';
  END IF;
  IF v_inv.billed_amount = 0 THEN
    RAISE EXCEPTION 'billed amount is 0; the SA must set a No charge reason' USING ERRCODE = '23514';
  END IF;

  -- Validate every line before writing any.
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_idx := v_idx + 1;
    v_mode := lower(btrim(COALESCE(v_line->>'mode', v_line->>'payment_mode', '')));
    IF v_mode NOT IN ('cash', 'upi', 'card', 'neft', 'cheque') THEN
      RAISE EXCEPTION 'line %: mode must be cash, upi, card, neft or cheque', v_idx USING ERRCODE = '23514';
    END IF;
    BEGIN
      v_amount := round((v_line->>'amount')::numeric, 2);
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'line %: amount is not a number', v_idx USING ERRCODE = '22023';
    END;
    IF v_amount IS NULL OR v_amount <= 0 THEN
      RAISE EXCEPTION 'line %: amount must be greater than 0', v_idx USING ERRCODE = '23514';
    END IF;
    IF v_mode <> 'cash' AND NULLIF(btrim(COALESCE(v_line->>'reference', '')), '') IS NULL THEN
      RAISE EXCEPTION 'line %: reference number is required for %', v_idx, upper(v_mode) USING ERRCODE = '23514';
    END IF;
    v_date := COALESCE(NULLIF(v_line->>'payment_received_date', '')::date, public.accounts_today());
    IF v_date > public.accounts_today() THEN
      RAISE EXCEPTION 'line %: payment date cannot be in the future', v_idx USING ERRCODE = '23514';
    END IF;
    v_total := v_total + v_amount;
  END LOOP;

  v_received := v_st.received;
  v_after := v_received + v_total;
  IF v_total > 0 AND v_after > v_inv.billed_amount THEN
    IF NOT public.accounts_has_permission('accounts_override') THEN
      RAISE EXCEPTION 'total received ₹% would exceed billed ₹%; a manager with Accounts Override must approve', v_after, v_inv.billed_amount
        USING ERRCODE = '23514';
    END IF;
    IF v_override IS NULL THEN
      RAISE EXCEPTION 'total received ₹% exceeds billed ₹%; an override reason is required', v_after, v_inv.billed_amount
        USING ERRCODE = '23514';
    END IF;
  ELSE
    v_override := NULL;
  END IF;

  v_actor_email := COALESCE(NULLIF(auth.jwt() ->> 'email', ''), auth.uid()::text);
  v_eff := public.accounts_mechanical_effective_invoice_date(p_reception_entry_id);

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_mode := lower(btrim(COALESCE(v_line->>'mode', v_line->>'payment_mode', '')));
    v_amount := round((v_line->>'amount')::numeric, 2);
    v_ref := CASE WHEN v_mode = 'cash' THEN NULL ELSE NULLIF(btrim(v_line->>'reference'), '') END;
    v_date := COALESCE(NULLIF(v_line->>'payment_received_date', '')::date, public.accounts_today());
    v_last_date := GREATEST(COALESCE(v_last_date, v_date), v_date);

    INSERT INTO public.accounts_mechanical_payment_lines (
      reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference,
      posted_by, posted_at, payment_received_date, voucher_no, remark, captured_by, override_reason
    ) VALUES (
      p_reception_entry_id, v_inv.id, v_amount, v_mode, v_ref,
      v_actor_email, now(), v_date, public.accounts_mechanical_next_voucher_no(v_mode, v_eff),
      NULLIF(btrim(COALESCE(v_line->>'remark', '')), ''), auth.uid(), v_override
    ) RETURNING * INTO v_new;
    v_ids := v_ids || v_new.id;

    PERFORM public.accounts_audit('payment_line', v_new.id::text, p_reception_entry_id,
      CASE WHEN v_override IS NULL THEN 'capture' ELSE 'capture_override' END,
      NULL, public.accounts_line_json(v_new));
  END LOOP;

  -- Round-off for what is still uncovered when the gap is within the limit.
  SELECT COALESCE(sum(amount) FILTER (WHERE payment_mode = 'round_off'), 0) INTO v_round
    FROM public.accounts_mechanical_payment_lines
   WHERE reception_entry_id = p_reception_entry_id AND voided_at IS NULL;
  v_lim := round(LEAST(v_inv.billed_amount * (SELECT round_off_pct FROM public.accounts_settings) / 100,
                       (SELECT round_off_cap FROM public.accounts_settings)), 2);
  v_uncovered := v_inv.billed_amount - v_after - v_round;

  IF v_inv.billed_amount - v_after > 0 AND v_inv.billed_amount - v_after <= v_lim AND v_uncovered > 0 THEN
    INSERT INTO public.accounts_mechanical_payment_lines (
      reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference,
      posted_by, posted_at, payment_received_date, remark, captured_by
    ) VALUES (
      p_reception_entry_id, v_inv.id, round(v_uncovered, 2), 'round_off', 'ROUND-OFF',
      v_actor_email, now(), COALESCE(v_last_date, public.accounts_today()),
      format('Auto round-off: gap ₹%s within limit ₹%s', round(v_uncovered, 2), v_lim), auth.uid()
    ) RETURNING * INTO v_new;
    v_ids := v_ids || v_new.id;
    PERFORM public.accounts_audit('payment_line', v_new.id::text, p_reception_entry_id, 'auto_round_off',
      NULL, public.accounts_line_json(v_new) || jsonb_build_object('round_off_limit', v_lim));
  ELSIF cardinality(v_ids) = 0 THEN
    RAISE EXCEPTION 'nothing to capture: add a payment line (the gap ₹% is not within the round-off limit ₹%)',
      v_inv.billed_amount - v_after, v_lim USING ERRCODE = '23514';
  END IF;

  RETURN jsonb_build_object('line_ids', to_jsonb(v_ids), 'status', public.accounts_status_json(p_reception_entry_id));
END;
$$;

-- ── Void a payment line (the only way to "edit": void and capture again) ────
-- Voiding a real payment also voids the job card's round-off lines (they no longer fit).
CREATE OR REPLACE FUNCTION public.accounts_void_payment_line(p_line_id bigint, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_line public.accounts_mechanical_payment_lines%ROWTYPE;
  v_after public.accounts_mechanical_payment_lines%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_name text;
  r record;
BEGIN
  PERFORM public.accounts_require_modify();
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'a reason is required to void a payment line' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_line FROM public.accounts_mechanical_payment_lines WHERE id = p_line_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment line % not found', p_line_id USING ERRCODE = 'P0002';
  END IF;
  IF v_line.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'payment line % is already voided', p_line_id USING ERRCODE = '23514';
  END IF;
  -- Serialise with captures on the same job card.
  PERFORM 1 FROM public.accounts_mechanical_invoices WHERE reception_entry_id = v_line.reception_entry_id FOR UPDATE;

  v_name := public.accounts_mechanical_actor_label();

  UPDATE public.accounts_mechanical_payment_lines
     SET voided_at = clock_timestamp(), voided_by = auth.uid(), voided_by_name = v_name, void_reason = v_reason
   WHERE id = v_line.id
   RETURNING * INTO v_after;
  PERFORM public.accounts_audit('payment_line', v_line.id::text, v_line.reception_entry_id, 'void',
    public.accounts_line_json(v_line), public.accounts_line_json(v_after));

  IF v_line.payment_mode <> 'round_off' THEN
    FOR r IN
      SELECT * FROM public.accounts_mechanical_payment_lines
       WHERE reception_entry_id = v_line.reception_entry_id AND voided_at IS NULL AND payment_mode = 'round_off'
       FOR UPDATE
    LOOP
      UPDATE public.accounts_mechanical_payment_lines
         SET voided_at = clock_timestamp(), voided_by = auth.uid(), voided_by_name = v_name,
             void_reason = format('auto: payment line %s voided', v_line.id)
       WHERE id = r.id
       RETURNING * INTO v_after;
      PERFORM public.accounts_audit('payment_line', r.id::text, v_line.reception_entry_id, 'void_round_off',
        jsonb_build_object('amount', r.amount, 'payment_mode', r.payment_mode), public.accounts_line_json(v_after));
    END LOOP;
  END IF;

  RETURN jsonb_build_object('status', public.accounts_status_json(v_line.reception_entry_id));
END;
$$;

-- Payment history of a job card, voided lines included (newest first).
CREATE OR REPLACE FUNCTION public.list_accounts_payment_lines(p_reception_entry_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT COALESCE(jsonb_agg(public.accounts_line_json(l) ORDER BY l.posted_at DESC, l.id DESC), '[]'::jsonb)
      FROM public.accounts_mechanical_payment_lines l
     WHERE l.reception_entry_id = p_reception_entry_id
  );
END;
$$;

-- ── No charge (SA / admin; billed must be 0) ───────────────────────────────
-- p_reason NULL clears it. Creates the invoice row from the SA's expected amount when missing.
CREATE OR REPLACE FUNCTION public.accounts_set_no_charge(p_reception_entry_id bigint, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_entry public.service_reception_entries%ROWTYPE;
  v_inv public.accounts_mechanical_invoices%ROWTYPE;
  v_reason public.accounts_no_charge_reason;
  v_received numeric;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF NOT (public.is_admin() OR public.has_module_modify('service_advisor')) THEN
    RAISE EXCEPTION 'permission denied: only the SA (Service Advisor modify) or an admin can set No charge' USING ERRCODE = '42501';
  END IF;
  IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NOT NULL THEN
    BEGIN
      v_reason := lower(btrim(p_reason))::public.accounts_no_charge_reason;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'No charge reason must be free_service, warranty, goodwill or internal' USING ERRCODE = '22023';
    END;
  END IF;

  SELECT * INTO v_entry FROM public.service_reception_entries WHERE id = p_reception_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reception entry % not found', p_reception_entry_id USING ERRCODE = 'P0002';
  END IF;
  IF v_entry.invoice_done_at IS NULL THEN
    RAISE EXCEPTION 'case is not Mark Done on Service Advisor' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_inv FROM public.accounts_mechanical_invoices WHERE reception_entry_id = p_reception_entry_id FOR UPDATE;
  IF NOT FOUND AND COALESCE(v_entry.expected_invoice_amount, -1) = 0 THEN
    PERFORM public.service_advisor_seed_mechanical_billed_amount(p_reception_entry_id, 0);
    SELECT * INTO v_inv FROM public.accounts_mechanical_invoices WHERE reception_entry_id = p_reception_entry_id FOR UPDATE;
  END IF;
  IF NOT FOUND OR v_inv.billed_amount IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'No charge needs billed = ₹0 (billed is %)', COALESCE(v_inv.billed_amount::text, 'not set') USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(sum(amount), 0) INTO v_received FROM public.accounts_mechanical_payment_lines
   WHERE reception_entry_id = p_reception_entry_id AND voided_at IS NULL AND payment_mode <> 'round_off';
  IF v_reason IS NOT NULL AND v_received > 0 THEN
    RAISE EXCEPTION 'money has been captured on this job card (₹%); void it before marking No charge', v_received USING ERRCODE = '23514';
  END IF;

  UPDATE public.accounts_mechanical_invoices
     SET no_charge_reason = v_reason,
         no_charge_by = CASE WHEN v_reason IS NULL THEN NULL ELSE auth.uid() END,
         no_charge_by_name = CASE WHEN v_reason IS NULL THEN NULL ELSE public.accounts_mechanical_actor_label() END,
         no_charge_at = CASE WHEN v_reason IS NULL THEN NULL ELSE clock_timestamp() END,
         updated_at = now()
   WHERE id = v_inv.id;

  PERFORM public.accounts_audit('invoice', v_inv.id::text, p_reception_entry_id,
    CASE WHEN v_reason IS NULL THEN 'clear_no_charge' ELSE 'set_no_charge' END,
    jsonb_build_object('no_charge_reason', v_inv.no_charge_reason),
    jsonb_build_object('no_charge_reason', v_reason));

  RETURN jsonb_build_object('status', public.accounts_status_json(p_reception_entry_id));
END;
$$;

-- ── Credit: request ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_request_credit(
  p_reception_entry_id bigint,
  p_amount numeric,
  p_reason_code text,
  p_note text,
  p_expected_date date
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_st record;
  v_inv public.accounts_mechanical_invoices%ROWTYPE;
  v_reason public.accounts_credit_reason;
  v_amount numeric := round(COALESCE(p_amount, 0), 2);
  v_check jsonb;
  v_customer bigint;
  v_req public.accounts_credit_requests%ROWTYPE;
BEGIN
  PERFORM public.accounts_require_modify();

  BEGIN
    v_reason := lower(btrim(COALESCE(p_reason_code, '')))::public.accounts_credit_reason;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'reason must be corporate_billing_cycle, customer_pays_later, insurance_claim or other' USING ERRCODE = '22023';
  END;
  IF NULLIF(btrim(COALESCE(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'a note is required' USING ERRCODE = '23514';
  END IF;
  IF p_expected_date IS NULL OR p_expected_date < public.accounts_today() THEN
    RAISE EXCEPTION 'expected payment date is required and cannot be before today' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_inv FROM public.accounts_mechanical_invoices WHERE reception_entry_id = p_reception_entry_id FOR UPDATE;
  SELECT * INTO v_st FROM public.accounts_row_status_internal(p_reception_entry_id);
  IF NOT FOUND OR NOT v_st.can_request_credit THEN
    RAISE EXCEPTION 'credit cannot be requested for this job card (status %)', COALESCE(v_st.status::text, 'unknown') USING ERRCODE = '23514';
  END IF;
  IF v_amount <= 0 OR v_amount > v_st.gap THEN
    RAISE EXCEPTION 'credit amount must be more than 0 and at most the remaining ₹%', v_st.gap USING ERRCODE = '23514';
  END IF;

  v_customer := public.accounts_customer_for_entry(p_reception_entry_id);
  v_check := public.accounts_credit_check_internal(p_reception_entry_id, v_amount, p_expected_date, NULL);

  INSERT INTO public.accounts_credit_requests (
    reception_entry_id, mechanical_invoice_id, customer_id, customer_type, amount, reason_code, note,
    expected_date, status, needs_senior, limit_check, requested_by, requested_by_name, requested_at
  ) VALUES (
    p_reception_entry_id, v_inv.id, v_customer, (v_check->>'customer_type')::public.accounts_customer_type,
    v_amount, v_reason, btrim(p_note), p_expected_date, 'requested', (v_check->>'needs_senior')::boolean,
    v_check, auth.uid(), public.accounts_mechanical_actor_label(), clock_timestamp()
  ) RETURNING * INTO v_req;

  PERFORM public.accounts_audit('credit_request', v_req.id::text, p_reception_entry_id, 'request', NULL, to_jsonb(v_req));

  RETURN jsonb_build_object('request', to_jsonb(v_req), 'status', public.accounts_status_json(p_reception_entry_id));
END;
$$;

-- Task for the SA when a credit request is rejected (Task management).
CREATE OR REPLACE FUNCTION public.accounts_notify_credit_rejected(p_request public.accounts_credit_requests)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_entry public.service_reception_entries%ROWTYPE;
  v_code text;
  v_name text;
  v_dealer text;
  v_actor text := public.accounts_mechanical_actor_label();
  v_task public.staff_tasks%ROWTYPE;
BEGIN
  SELECT * INTO v_entry FROM public.service_reception_entries WHERE id = p_request.reception_entry_id;
  v_code := NULLIF(upper(btrim(v_entry.sa_employee_code)), '');
  v_name := COALESCE(NULLIF(btrim(v_entry.sa_display_name), ''), NULLIF(btrim(v_entry.sa_name), ''));
  IF v_code IS NULL AND p_request.requested_by IS NOT NULL THEN
    -- No SA on the job card: tell the requester instead.
    SELECT upper(btrim(uel.employee_code)), em.employee_name INTO v_code, v_name
      FROM public.user_employee_links uel
      LEFT JOIN public.employee_master em ON em.employee_code = uel.employee_code
     WHERE uel.user_id = p_request.requested_by AND uel.is_active = true
     ORDER BY uel.created_at DESC NULLS LAST
     LIMIT 1;
  END IF;
  IF v_code IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_name IS NULL THEN
    SELECT em.employee_name INTO v_name FROM public.employee_master em WHERE upper(btrim(em.employee_code)) = v_code LIMIT 1;
  END IF;
  -- Every Mark-Done job card has a dealer code today; 'NA' only satisfies the NOT NULL check.
  v_dealer := COALESCE(NULLIF(btrim(v_entry.dealer_code), ''), 'NA');

  INSERT INTO public.staff_tasks (
    dealer_code, branch, department, title, description, priority, status,
    assigned_to_employee_code, assigned_to_name, assigned_by_user_id, assigned_by_name,
    due_at, linked_job_card_no, linked_reg_number, source_type
  ) VALUES (
    v_dealer, v_entry.branch, 'Service',
    format('Credit rejected: JC %s · %s', COALESCE(v_entry.jc_number, '—'), COALESCE(v_entry.reg_number, '—')),
    format('Credit request for ₹%s (%s) was rejected by %s.%sReason: %s%sCollect payment from the customer before the vehicle is released.',
           p_request.amount, replace(p_request.reason_code::text, '_', ' '), COALESCE(p_request.decided_by_name, v_actor),
           E'\n', p_request.decision_note, E'\n'),
    'high', 'pending',
    v_code, COALESCE(v_name, v_code), auth.uid(), v_actor,
    now() + interval '1 day', v_entry.jc_number, v_entry.reg_number, 'system_auto'
  ) RETURNING * INTO v_task;

  INSERT INTO public.staff_task_logs (task_id, action_type, new_status, remark, actor_user_id, actor_name)
  VALUES (v_task.id, 'created', 'pending', format('Accounts: credit request %s rejected', p_request.id), auth.uid(), v_actor);

  RETURN v_task.id;
END;
$$;

-- ── Credit: approve / reject ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_decide_credit(p_request_id bigint, p_approve boolean, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_req public.accounts_credit_requests%ROWTYPE;
  v_after public.accounts_credit_requests%ROWTYPE;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_task bigint;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_approve IS NULL THEN
    RAISE EXCEPTION 'p_approve is required' USING ERRCODE = '22023';
  END IF;
  IF NOT public.accounts_has_permission('accounts_credit_approve') THEN
    RAISE EXCEPTION 'permission denied: requires Accounts Credit Approve' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req FROM public.accounts_credit_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'credit request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;
  IF v_req.status <> 'requested' THEN
    RAISE EXCEPTION 'credit request % is already %', p_request_id, v_req.status USING ERRCODE = '23514';
  END IF;
  IF v_req.requested_by = auth.uid() THEN
    RAISE EXCEPTION 'you cannot decide a credit request you raised' USING ERRCODE = '42501';
  END IF;
  IF v_req.needs_senior AND NOT public.accounts_has_permission('accounts_credit_senior') THEN
    RAISE EXCEPTION 'this request needs a senior manager (Accounts Credit Senior): %', v_req.limit_check->'senior_reasons'
      USING ERRCODE = '42501';
  END IF;
  IF NOT p_approve AND v_note IS NULL THEN
    RAISE EXCEPTION 'a note is required to reject' USING ERRCODE = '23514';
  END IF;

  UPDATE public.accounts_credit_requests
     SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END::public.accounts_credit_status,
         decided_by = auth.uid(),
         decided_by_name = public.accounts_mechanical_actor_label(),
         decided_at = clock_timestamp(),
         decision_note = v_note
   WHERE id = v_req.id
   RETURNING * INTO v_after;

  IF NOT p_approve THEN
    v_task := public.accounts_notify_credit_rejected(v_after);
  END IF;

  PERFORM public.accounts_audit('credit_request', v_req.id::text, v_req.reception_entry_id,
    CASE WHEN p_approve THEN 'approve' ELSE 'reject' END,
    jsonb_build_object('status', v_req.status),
    jsonb_build_object('status', v_after.status, 'decision_note', v_note, 'needs_senior', v_req.needs_senior, 'sa_task_id', v_task));

  RETURN jsonb_build_object('request', to_jsonb(v_after), 'sa_task_id', v_task,
                            'status', public.accounts_status_json(v_req.reception_entry_id));
END;
$$;

-- ── Credit: revoke an approved credit ───────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_revoke_credit(p_request_id bigint, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_req public.accounts_credit_requests%ROWTYPE;
  v_after public.accounts_credit_requests%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF NOT public.accounts_has_permission('accounts_credit_approve') THEN
    RAISE EXCEPTION 'permission denied: requires Accounts Credit Approve' USING ERRCODE = '42501';
  END IF;
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'a reason is required to revoke credit' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_req FROM public.accounts_credit_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'credit request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;
  IF v_req.status <> 'approved' THEN
    RAISE EXCEPTION 'only approved credit can be revoked (this one is %)', v_req.status USING ERRCODE = '23514';
  END IF;

  UPDATE public.accounts_credit_requests
     SET status = 'revoked', revoked_by = auth.uid(), revoked_by_name = public.accounts_mechanical_actor_label(),
         revoked_at = clock_timestamp(), revoke_reason = v_reason
   WHERE id = v_req.id
   RETURNING * INTO v_after;

  PERFORM public.accounts_audit('credit_request', v_req.id::text, v_req.reception_entry_id, 'revoke',
    jsonb_build_object('status', v_req.status), jsonb_build_object('status', 'revoked', 'reason', v_reason));

  RETURN jsonb_build_object('request', to_jsonb(v_after), 'status', public.accounts_status_json(v_req.reception_entry_id));
END;
$$;

-- ── Credit: follow-up ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_log_followup(p_credit_request_id bigint, p_note text, p_next_date date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_req public.accounts_credit_requests%ROWTYPE;
  v_row public.accounts_credit_followups%ROWTYPE;
  v_next date;
BEGIN
  PERFORM public.accounts_require_modify();
  IF NULLIF(btrim(COALESCE(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'a note is required' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_req FROM public.accounts_credit_requests WHERE id = p_credit_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'credit request % not found', p_credit_request_id USING ERRCODE = 'P0002';
  END IF;
  IF v_req.status <> 'approved' THEN
    RAISE EXCEPTION 'follow-ups are for credit that is approved and open (this one is %)', v_req.status USING ERRCODE = '23514';
  END IF;
  v_next := COALESCE(p_next_date, public.accounts_today() + (SELECT followup_every_days FROM public.accounts_settings));
  IF v_next < public.accounts_today() THEN
    RAISE EXCEPTION 'next follow-up date cannot be in the past' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.accounts_credit_followups (credit_request_id, note, next_followup_date, created_by, created_by_name)
  VALUES (v_req.id, btrim(p_note), v_next, auth.uid(), public.accounts_mechanical_actor_label())
  RETURNING * INTO v_row;

  PERFORM public.accounts_audit('credit_followup', v_row.id::text, v_req.reception_entry_id, 'followup', NULL, to_jsonb(v_row));
  RETURN to_jsonb(v_row);
END;
$$;

-- ── Gatepass ────────────────────────────────────────────────────────────────
-- Writes the job card's gate_pass_* columns and the customer-app payload (as before).
CREATE OR REPLACE FUNCTION public.accounts_write_gatepass_payload(p_reception_entry_id bigint, p_gp_no text, p_reason public.accounts_gatepass_reason)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_entry public.service_reception_entries%ROWTYPE;
  v_inv public.accounts_mechanical_invoices%ROWTYPE;
  v_st record;
  v_old_reason text;
  v_norm text;
  v_payload jsonb;
  v_bot_id bigint;
  v_credit public.accounts_credit_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_entry FROM public.service_reception_entries WHERE id = p_reception_entry_id;
  SELECT * INTO v_inv FROM public.accounts_mechanical_invoices WHERE reception_entry_id = p_reception_entry_id;
  SELECT * INTO v_st FROM public.accounts_row_status_internal(p_reception_entry_id);
  IF p_reason = 'on_credit' THEN
    SELECT * INTO v_credit FROM public.accounts_credit_requests WHERE id = v_st.credit_request_id;
  END IF;
  -- settlement_reason keeps the values the customer app already understands.
  v_old_reason := CASE p_reason WHEN 'settled' THEN 'paid' WHEN 'round_off' THEN 'short_payment'
                                WHEN 'on_credit' THEN 'keep_on_credit' ELSE 'no_charge' END;
  v_norm := upper(btrim(COALESCE(v_entry.reg_number, 'VEHICLE')));

  v_payload := jsonb_build_object(
    'gate_pass_no', p_gp_no,
    'reg_number', v_norm,
    'customer_name', COALESCE(NULLIF(btrim(v_entry.owner_name), ''), 'Customer'),
    'customer_phone', v_entry.owner_phone,
    'job_card_no', v_entry.jc_number,
    'invoice_no', v_inv.invoice_number,
    'invoice_date', v_inv.invoice_date,
    'billed_amount', v_inv.billed_amount,
    'amount_received', v_st.received,
    'round_off_amount', v_st.round_off,
    'remaining_amount', GREATEST(COALESCE(v_st.gap, 0) - COALESCE(v_st.round_off, 0), 0),
    'payment_status', CASE p_reason WHEN 'settled' THEN 'Paid' WHEN 'round_off' THEN 'Paid (round-off)'
                                    WHEN 'on_credit' THEN 'On credit' ELSE 'No charge' END,
    'settlement_reason', v_old_reason,
    'release_reason', p_reason,
    'no_charge_reason', v_inv.no_charge_reason,
    'keep_on_credit', p_reason = 'on_credit',
    'keep_on_credit_reason', CASE WHEN p_reason = 'on_credit' THEN v_credit.note END,
    'keep_on_credit_approved_by', CASE WHEN p_reason = 'on_credit' THEN v_credit.decided_by_name END,
    'keep_on_credit_approved_at', CASE WHEN p_reason = 'on_credit' THEN v_credit.decided_at END,
    'credit_expected_date', CASE WHEN p_reason = 'on_credit' THEN v_credit.expected_date END,
    'issued_at', to_char(now() AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH:MI AM'),
    'issued_by', public.accounts_mechanical_actor_label(),
    'branch', COALESCE(v_entry.branch, 'Sitapura Workshop'),
    'qr_token', 'GP_AUTH_' || p_gp_no || '_' || v_norm || '_SECURE'
  );

  SELECT id INTO v_bot_id
    FROM public.post_feedback_bot_data
   WHERE vehicle_registration_number = v_norm AND mode = 'customer_gatepass_payload'
   ORDER BY complaint_date_time DESC NULLS LAST
   LIMIT 1;
  IF v_bot_id IS NOT NULL THEN
    UPDATE public.post_feedback_bot_data
       SET customer_name = v_payload ->> 'customer_name', mobile_number = v_entry.owner_phone, rating = 5,
           feedback_text = v_payload::text, service_type = 'Gate Pass #' || p_gp_no,
           primary_complaint_area = 'Gate Pass Issued', complaint_date_time = now()
     WHERE id = v_bot_id;
  ELSE
    INSERT INTO public.post_feedback_bot_data (
      vehicle_registration_number, customer_name, mobile_number, rating,
      feedback_text, service_type, mode, primary_complaint_area, complaint_date_time
    ) VALUES (
      v_norm, v_payload ->> 'customer_name', v_entry.owner_phone, 5,
      v_payload::text, 'Gate Pass #' || p_gp_no, 'customer_gatepass_payload', 'Gate Pass Issued', now()
    );
  END IF;

  UPDATE public.service_reception_entries
     SET gate_pass_issued = true, gate_pass_number = p_gp_no
   WHERE id = p_reception_entry_id;

  RETURN v_payload;
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_gatepass_json(p_gatepass_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT jsonb_build_object(
    'gatepass_id', g.id, 'gp_number', g.gp_number, 'reception_entry_id', g.reception_entry_id,
    'issued_reason', g.issued_reason, 'is_legacy', g.is_legacy,
    'jc_number', e.jc_number, 'reg_number', e.reg_number, 'model', e.model,
    'customer_name', e.owner_name, 'customer_phone', e.owner_phone, 'branch', e.branch,
    'sa_name', COALESCE(NULLIF(btrim(e.sa_display_name), ''), e.sa_name),
    'invoice_number', inv.invoice_number, 'invoice_date', inv.invoice_date,
    'billed_amount', COALESCE(g.billed_amount, inv.billed_amount),
    'received_amount', g.received_amount, 'round_off_amount', g.round_off_amount,
    'no_charge_reason', inv.no_charge_reason,
    'credit_request_id', g.credit_request_id,
    'credit_expected_date', cr.expected_date, 'credit_approved_by', cr.decided_by_name,
    'issued_by', g.issued_by_name, 'issued_at', g.issued_at,
    'cancelled_at', g.cancelled_at, 'cancelled_by', g.cancelled_by_name, 'cancel_reason', g.cancel_reason,
    'print_count', (SELECT count(*) FROM public.accounts_gatepass_prints p WHERE p.gatepass_id = g.id)
  )
    FROM public.accounts_gatepasses g
    JOIN public.service_reception_entries e ON e.id = g.reception_entry_id
    LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = g.reception_entry_id
    LEFT JOIN public.accounts_credit_requests cr ON cr.id = g.credit_request_id
   WHERE g.id = p_gatepass_id;
$$;

CREATE OR REPLACE FUNCTION public.accounts_issue_gatepass(p_reception_entry_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_st record;
  v_reason public.accounts_gatepass_reason;
  v_fy text;
  v_no integer;
  v_gp public.accounts_gatepasses%ROWTYPE;
BEGIN
  PERFORM public.accounts_require_modify();

  -- Serialise issues for this job card.
  PERFORM 1 FROM public.service_reception_entries WHERE id = p_reception_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reception entry % not found', p_reception_entry_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_st FROM public.accounts_row_status_internal(p_reception_entry_id);
  IF v_st.gatepass_id IS NOT NULL THEN
    RAISE EXCEPTION 'gatepass % is already issued for this job card; reprint it instead', v_st.gp_number USING ERRCODE = '23505';
  END IF;
  IF NOT v_st.can_gatepass THEN
    RAISE EXCEPTION 'gatepass not allowed: status is % %', v_st.status,
      CASE WHEN v_st.status IN ('settled', 'settled_round_off', 'on_credit') AND NULLIF(btrim(v_st.invoice_number), '') IS NULL
           THEN 'and the invoice number is missing' ELSE '' END
      USING ERRCODE = '23514';
  END IF;

  v_reason := CASE v_st.status WHEN 'settled' THEN 'settled' WHEN 'settled_round_off' THEN 'round_off'
                               WHEN 'no_charge' THEN 'no_charge' ELSE 'on_credit' END;
  v_fy := public.accounts_fy_code(now());
  INSERT INTO public.accounts_gatepass_counters AS c (fy, last_no) VALUES (v_fy, 1)
  ON CONFLICT (fy) DO UPDATE SET last_no = c.last_no + 1
  RETURNING last_no INTO v_no;

  INSERT INTO public.accounts_gatepasses (
    gp_number, reception_entry_id, issued_reason, billed_amount, received_amount, round_off_amount,
    credit_request_id, issued_by, issued_by_name, issued_at
  ) VALUES (
    'GP-' || v_fy || '-' || lpad(v_no::text, 6, '0'), p_reception_entry_id, v_reason, v_st.billed, v_st.received, v_st.round_off,
    CASE WHEN v_reason = 'on_credit' THEN v_st.credit_request_id END,
    auth.uid(), public.accounts_mechanical_actor_label(), clock_timestamp()
  ) RETURNING * INTO v_gp;

  PERFORM public.accounts_write_gatepass_payload(p_reception_entry_id, v_gp.gp_number, v_reason);
  PERFORM public.accounts_audit('gatepass', v_gp.id::text, p_reception_entry_id, 'issue', NULL, to_jsonb(v_gp));

  RETURN public.accounts_gatepass_json(v_gp.id);
END;
$$;

-- Records a print. Copy 1 is the original; later copies are DUPLICATE.
CREATE OR REPLACE FUNCTION public.accounts_print_gatepass(p_gatepass_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_gp public.accounts_gatepasses%ROWTYPE;
  v_print public.accounts_gatepass_prints%ROWTYPE;
BEGIN
  PERFORM public.accounts_require_modify();
  SELECT * INTO v_gp FROM public.accounts_gatepasses WHERE id = p_gatepass_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'gatepass % not found', p_gatepass_id USING ERRCODE = 'P0002';
  END IF;
  IF v_gp.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'gatepass % was cancelled and cannot be printed', v_gp.gp_number USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.accounts_gatepass_prints (gatepass_id, copy_no, printed_by, printed_by_name)
  VALUES (v_gp.id,
          COALESCE((SELECT max(copy_no) FROM public.accounts_gatepass_prints WHERE gatepass_id = v_gp.id), 0) + 1,
          auth.uid(), public.accounts_mechanical_actor_label())
  RETURNING * INTO v_print;

  PERFORM public.accounts_audit('gatepass', v_gp.id::text, v_gp.reception_entry_id,
    CASE WHEN v_print.copy_no = 1 THEN 'print' ELSE 'reprint' END,
    NULL, jsonb_build_object('copy_no', v_print.copy_no, 'gp_number', v_gp.gp_number));

  RETURN public.accounts_gatepass_json(v_gp.id) || jsonb_build_object(
    'copy_no', v_print.copy_no,
    'is_duplicate', v_print.copy_no > 1,
    'printed_by', v_print.printed_by_name,
    'printed_at', v_print.printed_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_cancel_gatepass(p_gatepass_id bigint, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_gp public.accounts_gatepasses%ROWTYPE;
  v_after public.accounts_gatepasses%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF NOT public.accounts_has_permission('accounts_credit_approve') THEN
    RAISE EXCEPTION 'permission denied: cancelling a gatepass needs a manager (Accounts Credit Approve)' USING ERRCODE = '42501';
  END IF;
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'a reason is required to cancel a gatepass' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_gp FROM public.accounts_gatepasses WHERE id = p_gatepass_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'gatepass % not found', p_gatepass_id USING ERRCODE = 'P0002';
  END IF;
  IF v_gp.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'gatepass % is already cancelled', v_gp.gp_number USING ERRCODE = '23514';
  END IF;

  UPDATE public.accounts_gatepasses
     SET cancelled_at = clock_timestamp(), cancelled_by = auth.uid(),
         cancelled_by_name = public.accounts_mechanical_actor_label(), cancel_reason = v_reason
   WHERE id = v_gp.id
   RETURNING * INTO v_after;

  -- The customer app stops showing it once the job card says no gatepass.
  UPDATE public.service_reception_entries
     SET gate_pass_issued = false, gate_pass_number = NULL
   WHERE id = v_gp.reception_entry_id
     AND gate_pass_number IS NOT DISTINCT FROM v_gp.gp_number;

  PERFORM public.accounts_audit('gatepass', v_gp.id::text, v_gp.reception_entry_id, 'cancel',
    jsonb_build_object('gp_number', v_gp.gp_number), jsonb_build_object('cancel_reason', v_reason));

  RETURN public.accounts_gatepass_json(v_gp.id) || jsonb_build_object('status', public.accounts_status_json(v_gp.reception_entry_id));
END;
$$;

-- ── Lists: approvals queue, credit ageing, audit ────────────────────────────
CREATE OR REPLACE FUNCTION public.list_accounts_credit_requests(
  p_status text DEFAULT 'requested',
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_status public.accounts_credit_status;
  v_can_approve boolean;
  v_can_senior boolean;
  v_rows jsonb;
  v_total bigint;
  v_counts jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  IF p_status IS NOT NULL THEN
    v_status := p_status::public.accounts_credit_status;
  END IF;
  v_can_approve := public.accounts_has_permission('accounts_credit_approve');
  v_can_senior := public.accounts_has_permission('accounts_credit_senior');

  SELECT count(*) INTO v_total FROM public.accounts_credit_requests r WHERE v_status IS NULL OR r.status = v_status;
  SELECT jsonb_object_agg(s, COALESCE(n, 0)) INTO v_counts
    FROM unnest(enum_range(NULL::public.accounts_credit_status)) s
    LEFT JOIN (SELECT status, count(*) n FROM public.accounts_credit_requests GROUP BY status) c ON c.status = s;

  SELECT COALESCE(jsonb_agg(x ORDER BY x_order DESC, x_id DESC), '[]'::jsonb) INTO v_rows
    FROM (
      SELECT r.requested_at AS x_order, r.id AS x_id,
             to_jsonb(r)
             || jsonb_build_object(
                  'jc_number', e.jc_number, 'reg_number', e.reg_number, 'owner_name', e.owner_name, 'owner_phone', e.owner_phone,
                  'sa_name', COALESCE(NULLIF(btrim(e.sa_display_name), ''), e.sa_name),
                  'invoice_number', inv.invoice_number, 'billed_amount', inv.billed_amount,
                  'received_amount', COALESCE(inv.amount_received, 0),
                  'gap', COALESCE(inv.billed_amount, 0) - COALESCE(inv.amount_received, 0),
                  'limit_check_now', CASE WHEN r.status = 'requested'
                                          THEN public.accounts_credit_check_internal(r.reception_entry_id, r.amount, r.expected_date, r.id) END,
                  'can_decide', r.status = 'requested' AND v_can_approve
                                AND r.requested_by IS DISTINCT FROM auth.uid()
                                AND (NOT r.needs_senior OR v_can_senior),
                  'cannot_decide_reason', CASE
                     WHEN r.status <> 'requested' THEN NULL
                     WHEN NOT v_can_approve THEN 'needs Accounts Credit Approve'
                     WHEN r.requested_by = auth.uid() THEN 'you raised this request'
                     WHEN r.needs_senior AND NOT v_can_senior THEN 'needs senior manager'
                   END
                ) AS x
        FROM public.accounts_credit_requests r
        JOIN public.service_reception_entries e ON e.id = r.reception_entry_id
        LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = r.reception_entry_id
       WHERE v_status IS NULL OR r.status = v_status
       ORDER BY r.requested_at DESC, r.id DESC
       LIMIT v_limit OFFSET v_offset
    ) q;

  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'counts', v_counts, 'limit', v_limit, 'offset', v_offset,
                            'can_approve', v_can_approve, 'can_senior', v_can_senior);
END;
$$;

-- Approved, open credit. Age is counted from the gatepass date (approval date until a gatepass exists).
-- Buckets: 0_7, 8_30 (up to escalate_after_days), 30_plus (escalated), and past_expected.
CREATE OR REPLACE FUNCTION public.list_accounts_credit_ageing(
  p_bucket text DEFAULT NULL,
  p_overdue_only boolean DEFAULT false,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_today date := public.accounts_today();
  v_esc integer;
  v_every integer;
  v_rows jsonb;
  v_totals jsonb;
  v_total bigint;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  IF p_bucket IS NOT NULL AND p_bucket NOT IN ('0_7', '8_30', '30_plus', 'past_expected') THEN
    RAISE EXCEPTION 'p_bucket must be 0_7, 8_30, 30_plus or past_expected' USING ERRCODE = '22023';
  END IF;
  SELECT escalate_after_days, followup_every_days INTO v_esc, v_every FROM public.accounts_settings;

  WITH base AS (
    SELECT r.*, e.jc_number, e.reg_number, e.owner_name, e.owner_phone,
           COALESCE(NULLIF(btrim(e.sa_display_name), ''), e.sa_name) AS sa_name,
           inv.invoice_number, inv.billed_amount,
           GREATEST(COALESCE(inv.billed_amount, 0) - COALESCE(inv.amount_received, 0) - COALESCE(inv.round_off_amount, 0), 0) AS outstanding,
           g.id AS gatepass_id, g.gp_number, g.issued_at AS gatepass_at,
           v_today - (COALESCE(g.issued_at, r.decided_at, r.requested_at) AT TIME ZONE 'Asia/Kolkata')::date AS age_days,
           fu.note AS last_followup_note, fu.created_at AS last_followup_at, fu.created_by_name AS last_followup_by,
           fu.next_followup_date
      FROM public.accounts_credit_requests r
      JOIN public.service_reception_entries e ON e.id = r.reception_entry_id
      LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = r.reception_entry_id
      LEFT JOIN LATERAL (
        SELECT g.id, g.gp_number, g.issued_at FROM public.accounts_gatepasses g
         WHERE g.reception_entry_id = r.reception_entry_id AND g.cancelled_at IS NULL LIMIT 1
      ) g ON true
      LEFT JOIN LATERAL (
        SELECT f.note, f.created_at, f.created_by_name, f.next_followup_date FROM public.accounts_credit_followups f
         WHERE f.credit_request_id = r.id ORDER BY f.created_at DESC, f.id DESC LIMIT 1
      ) fu ON true
     WHERE r.status = 'approved'
  ), b AS (
    SELECT base.*,
           CASE WHEN age_days <= 7 THEN '0_7' WHEN age_days <= v_esc THEN '8_30' ELSE '30_plus' END AS bucket,
           expected_date < v_today AS past_expected,
           COALESCE(next_followup_date, (COALESCE(last_followup_at, gatepass_at, decided_at) AT TIME ZONE 'Asia/Kolkata')::date + v_every) <= v_today AS followup_due
      FROM base
  ), f AS (
    SELECT * FROM b
     WHERE (p_bucket IS NULL
            OR (p_bucket = 'past_expected' AND past_expected)
            OR (p_bucket <> 'past_expected' AND bucket = p_bucket))
       AND (NOT COALESCE(p_overdue_only, false) OR past_expected)
  )
  SELECT
    (SELECT jsonb_build_object(
       '0_7', jsonb_build_object('count', count(*) FILTER (WHERE bucket = '0_7'), 'amount', COALESCE(sum(outstanding) FILTER (WHERE bucket = '0_7'), 0)),
       '8_30', jsonb_build_object('count', count(*) FILTER (WHERE bucket = '8_30'), 'amount', COALESCE(sum(outstanding) FILTER (WHERE bucket = '8_30'), 0)),
       '30_plus', jsonb_build_object('count', count(*) FILTER (WHERE bucket = '30_plus'), 'amount', COALESCE(sum(outstanding) FILTER (WHERE bucket = '30_plus'), 0)),
       'past_expected', jsonb_build_object('count', count(*) FILTER (WHERE past_expected), 'amount', COALESCE(sum(outstanding) FILTER (WHERE past_expected), 0)),
       'all', jsonb_build_object('count', count(*), 'amount', COALESCE(sum(outstanding), 0))
     ) FROM b),
    (SELECT count(*) FROM f),
    (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.age_days DESC, p.id), '[]'::jsonb)
       FROM (SELECT f.id, f.reception_entry_id, f.jc_number, f.reg_number, f.owner_name, f.owner_phone, f.sa_name,
                    f.invoice_number, f.billed_amount, f.amount, f.outstanding, f.reason_code, f.note, f.expected_date,
                    f.decided_by_name AS approved_by, f.decided_at AS approved_at, f.customer_type,
                    f.gatepass_id, f.gp_number, f.gatepass_at, f.age_days, f.bucket, f.past_expected,
                    f.last_followup_note, f.last_followup_at, f.last_followup_by, f.next_followup_date, f.followup_due,
                    f.is_legacy
               FROM f ORDER BY f.age_days DESC, f.id LIMIT v_limit OFFSET v_offset) p)
    INTO v_totals, v_total, v_rows;

  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'buckets', v_totals,
                            'escalate_after_days', v_esc, 'followup_every_days', v_every,
                            'limit', v_limit, 'offset', v_offset);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_accounts_audit_log(
  p_reception_entry_id bigint DEFAULT NULL,
  p_entity text DEFAULT NULL,
  p_action text DEFAULT NULL,
  p_actor text DEFAULT NULL,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_actor text := public.accounts_search_pattern(p_actor);
  v_rows jsonb;
  v_total bigint;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  WITH f AS (
    SELECT a.*
      FROM public.accounts_audit_log a
     WHERE (p_reception_entry_id IS NULL OR a.reception_entry_id = p_reception_entry_id)
       AND (p_entity IS NULL OR a.entity = p_entity)
       AND (p_action IS NULL OR a.action = p_action)
       AND (v_actor IS NULL OR a.actor_name ILIKE v_actor)
       AND (p_from IS NULL OR a.at >= p_from)
       AND (p_to IS NULL OR a.at < p_to)
  )
  SELECT (SELECT count(*) FROM f),
         (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.at DESC, p.id DESC), '[]'::jsonb)
            FROM (SELECT f.*, e.jc_number, e.reg_number
                    FROM f LEFT JOIN public.service_reception_entries e ON e.id = f.reception_entry_id
                   ORDER BY f.at DESC, f.id DESC LIMIT v_limit OFFSET v_offset) p)
    INTO v_total, v_rows;

  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_limit, 'offset', v_offset);
END;
$$;

-- ── Settings: credit limits, customers, round-off ───────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_set_credit_limit(p_customer_type text, p_limit_amount numeric, p_max_days integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_old public.accounts_credit_limits%ROWTYPE;
  v_new public.accounts_credit_limits%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.accounts_has_permission('accounts_credit_senior') THEN
    RAISE EXCEPTION 'permission denied: requires Accounts Credit Senior' USING ERRCODE = '42501';
  END IF;
  IF p_limit_amount IS NOT NULL AND p_limit_amount < 0 THEN
    RAISE EXCEPTION 'limit cannot be negative' USING ERRCODE = '23514';
  END IF;
  IF p_max_days IS NOT NULL AND p_max_days <= 0 THEN
    RAISE EXCEPTION 'max days must be more than 0' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_old FROM public.accounts_credit_limits WHERE customer_type = p_customer_type::public.accounts_customer_type FOR UPDATE;
  UPDATE public.accounts_credit_limits
     SET limit_amount = round(p_limit_amount, 2), max_days = p_max_days, updated_by = auth.uid(), updated_at = now()
   WHERE customer_type = p_customer_type::public.accounts_customer_type
   RETURNING * INTO v_new;
  PERFORM public.accounts_audit('credit_limit', p_customer_type, NULL, 'update', to_jsonb(v_old), to_jsonb(v_new));
  RETURN to_jsonb(v_new);
END;
$$;

-- Create / update a customer by phone (type, GSTIN, name).
CREATE OR REPLACE FUNCTION public.accounts_set_customer(
  p_phone text,
  p_customer_type text,
  p_display_name text DEFAULT NULL,
  p_gstin text DEFAULT NULL,
  p_busy_party_code text DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_phone text := public.cash_book_normalize_mobile(p_phone);
  v_old public.accounts_customers%ROWTYPE;
  v_new public.accounts_customers%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.accounts_has_permission('accounts_credit_senior') THEN
    RAISE EXCEPTION 'permission denied: requires Accounts Credit Senior' USING ERRCODE = '42501';
  END IF;
  IF v_phone IS NULL THEN
    RAISE EXCEPTION 'a valid 10-digit phone number is required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_old FROM public.accounts_customers WHERE phone = v_phone FOR UPDATE;
  INSERT INTO public.accounts_customers AS c (phone, display_name, customer_type, gstin, busy_party_code, notes, updated_by)
  VALUES (v_phone, NULLIF(btrim(p_display_name), ''), p_customer_type::public.accounts_customer_type,
          NULLIF(upper(btrim(COALESCE(p_gstin, ''))), ''), NULLIF(btrim(p_busy_party_code), ''), NULLIF(btrim(p_notes), ''), auth.uid())
  ON CONFLICT (phone) DO UPDATE SET
    display_name = COALESCE(EXCLUDED.display_name, c.display_name),
    customer_type = EXCLUDED.customer_type,
    gstin = EXCLUDED.gstin,
    busy_party_code = EXCLUDED.busy_party_code,
    notes = EXCLUDED.notes,
    updated_by = auth.uid(),
    updated_at = now()
  RETURNING * INTO v_new;
  PERFORM public.accounts_audit('customer', v_new.id::text, NULL, CASE WHEN v_old.id IS NULL THEN 'create' ELSE 'update' END,
    to_jsonb(v_old), to_jsonb(v_new));
  RETURN to_jsonb(v_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_update_settings(
  p_round_off_pct numeric DEFAULT NULL,
  p_round_off_cap numeric DEFAULT NULL,
  p_followup_every_days integer DEFAULT NULL,
  p_escalate_after_days integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_old public.accounts_settings%ROWTYPE;
  v_new public.accounts_settings%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: requires admin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_old FROM public.accounts_settings FOR UPDATE;
  UPDATE public.accounts_settings
     SET round_off_pct = COALESCE(p_round_off_pct, round_off_pct),
         round_off_cap = COALESCE(p_round_off_cap, round_off_cap),
         followup_every_days = COALESCE(p_followup_every_days, followup_every_days),
         escalate_after_days = COALESCE(p_escalate_after_days, escalate_after_days),
         updated_by = auth.uid(), updated_at = now()
  RETURNING * INTO v_new;
  PERFORM public.accounts_audit('settings', 'accounts_settings', NULL, 'update', to_jsonb(v_old), to_jsonb(v_new));
  RETURN to_jsonb(v_new);
END;
$$;

-- What the current user may do (for the screens; the RPCs check again).
CREATE OR REPLACE FUNCTION public.accounts_my_permissions()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT jsonb_build_object(
    'view', public.accounts_can_access(),
    'modify', public.accounts_can_modify(),
    'credit_approve', public.accounts_has_permission('accounts_credit_approve'),
    'credit_senior', public.accounts_has_permission('accounts_credit_senior'),
    'override', public.accounts_has_permission('accounts_override'),
    'no_charge', public.is_admin() OR public.has_module_modify('service_advisor'),
    'admin', public.is_admin(),
    'settings', (SELECT to_jsonb(s) - 'id' FROM public.accounts_settings s)
  );
$$;

-- ── Old RPCs used by the current screens, now on the new rules ──────────────
-- Add: one capture line (bank → neft). Over-billing is blocked; reference is required for non-cash.
CREATE OR REPLACE FUNCTION public.add_accounts_mechanical_payment(
  p_reception_entry_id bigint,
  p_amount numeric,
  p_payment_mode text,
  p_reference text DEFAULT NULL::text,
  p_payment_received_date date DEFAULT NULL::date,
  p_remark text DEFAULT NULL::text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_mode text := public.accounts_normalize_mode(p_payment_mode);
BEGIN
  IF v_mode NOT IN ('cash', 'upi', 'card', 'neft', 'cheque') THEN
    RAISE EXCEPTION 'invalid payment_mode (use cash, upi, card, neft/bank or cheque)' USING ERRCODE = '23514';
  END IF;
  IF p_payment_received_date IS NULL THEN
    RAISE EXCEPTION 'payment received date is required' USING ERRCODE = '23514';
  END IF;
  PERFORM public.accounts_capture_payment(
    p_reception_entry_id,
    jsonb_build_array(jsonb_build_object('mode', v_mode, 'amount', p_amount, 'reference', p_reference,
                                         'payment_received_date', p_payment_received_date, 'remark', p_remark)),
    NULL);
  RETURN public.accounts_mechanical_case_json(p_reception_entry_id);
END;
$$;

-- Update (admin): void the line and capture the corrected one.
CREATE OR REPLACE FUNCTION public.update_accounts_mechanical_payment(
  p_payment_line_id bigint,
  p_amount numeric,
  p_payment_mode text,
  p_reference text DEFAULT NULL::text,
  p_payment_received_date date DEFAULT NULL::date,
  p_remark text DEFAULT NULL::text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_line public.accounts_mechanical_payment_lines%ROWTYPE;
  v_mode text := public.accounts_normalize_mode(p_payment_mode);
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: requires platform admin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_line FROM public.accounts_mechanical_payment_lines WHERE id = p_payment_line_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mechanical payment line % not found', p_payment_line_id USING ERRCODE = 'P0002';
  END IF;
  IF v_mode NOT IN ('cash', 'upi', 'card', 'neft', 'cheque') THEN
    RAISE EXCEPTION 'invalid payment_mode' USING ERRCODE = '23514';
  END IF;
  PERFORM public.accounts_void_payment_line(p_payment_line_id, 'edited on the old Accounts screen');
  PERFORM public.accounts_capture_payment(
    v_line.reception_entry_id,
    jsonb_build_array(jsonb_build_object('mode', v_mode, 'amount', p_amount, 'reference', p_reference,
                                         'payment_received_date', COALESCE(p_payment_received_date, v_line.payment_received_date),
                                         'remark', p_remark)),
    NULL);
  RETURN public.accounts_mechanical_case_json(v_line.reception_entry_id);
END;
$$;

-- Delete (admin): now a void.
CREATE OR REPLACE FUNCTION public.delete_accounts_mechanical_payment(p_payment_line_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_line public.accounts_mechanical_payment_lines%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: requires platform admin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_line FROM public.accounts_mechanical_payment_lines WHERE id = p_payment_line_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mechanical payment line % not found', p_payment_line_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.accounts_void_payment_line(p_payment_line_id, 'deleted on the old Accounts screen');
  RETURN public.accounts_mechanical_case_json(v_line.reception_entry_id);
END;
$$;

-- Issue (old screen): first call issues a numbered gatepass; later calls return the same one.
CREATE OR REPLACE FUNCTION public.issue_accounts_mechanical_gatepass(p_reception_entry_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_gp public.accounts_gatepasses%ROWTYPE;
  v_text text;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_gp FROM public.accounts_gatepasses
   WHERE reception_entry_id = p_reception_entry_id AND cancelled_at IS NULL;
  IF NOT FOUND THEN
    PERFORM public.accounts_issue_gatepass(p_reception_entry_id);
    SELECT * INTO v_gp FROM public.accounts_gatepasses
     WHERE reception_entry_id = p_reception_entry_id AND cancelled_at IS NULL;
  END IF;
  SELECT b.feedback_text INTO v_text
    FROM public.post_feedback_bot_data b
   WHERE b.mode = 'customer_gatepass_payload' AND b.service_type = 'Gate Pass #' || v_gp.gp_number
   ORDER BY b.complaint_date_time DESC NULLS LAST
   LIMIT 1;
  IF v_text IS NULL OR v_gp.is_legacy THEN
    RETURN public.accounts_write_gatepass_payload(p_reception_entry_id, v_gp.gp_number, COALESCE(v_gp.issued_reason, 'settled'));
  END IF;
  RETURN v_text::jsonb;
END;
$$;

-- Keep on credit (old screen): revoke only. New credit = accounts_request_credit + accounts_decide_credit.
CREATE OR REPLACE FUNCTION public.set_accounts_mechanical_keep_on_credit(
  p_reception_entry_id bigint,
  p_keep_on_credit boolean,
  p_reason text DEFAULT NULL::text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_id bigint;
BEGIN
  IF COALESCE(p_keep_on_credit, false) THEN
    RAISE EXCEPTION 'Keep on Credit is replaced by Request credit → manager approval' USING ERRCODE = '0A000';
  END IF;
  SELECT id INTO v_id FROM public.accounts_credit_requests
   WHERE reception_entry_id = p_reception_entry_id AND status = 'approved';
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'no approved credit on this job card' USING ERRCODE = '23514';
  END IF;
  PERFORM public.accounts_revoke_credit(v_id, COALESCE(NULLIF(btrim(p_reason), ''), 'revoked on the old Accounts screen'));
  RETURN public.accounts_mechanical_case_json(p_reception_entry_id);
END;
$$;

-- ── Phase 1 list / summary / export, on the new rules ───────────────────────
-- Received excludes voided and round-off lines; new optional filter p_desk_status (accounts_desk_status values).
DROP FUNCTION public.export_accounts_mechanical_cases(timestamptz, timestamptz, text[], text, text, text, text);
DROP FUNCTION public.accounts_mechanical_summary(timestamptz, timestamptz, text, text, text[]);
DROP FUNCTION public.list_accounts_mechanical_cases_v2(timestamptz, timestamptz, text[], text, text, integer, integer, text, text);
DROP FUNCTION public.accounts_mechanical_case_row_json(bigint);
DROP FUNCTION public.accounts_mechanical_filtered(timestamptz, timestamptz, text[], text, text, text, text);

CREATE FUNCTION public.accounts_mechanical_filtered(
  p_from timestamptz,
  p_to timestamptz,
  p_status text[],
  p_sa text,
  p_search text,
  p_date_basis text,
  p_payment_mode text,
  p_desk_status text[] DEFAULT NULL
) RETURNS TABLE (reception_entry_id bigint, invoice_done_at timestamptz)
LANGUAGE sql
STABLE
AS $$
  SELECT e.id, e.invoice_done_at
    FROM public.service_reception_entries e
    LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = e.id
   WHERE e.invoice_done_at IS NOT NULL
     AND NULLIF(btrim(e.jc_number), '') IS NOT NULL
     AND public.is_floor_incharge_service_type(e.service_type)
     AND (
       COALESCE(p_date_basis, 'mark_done') <> 'mark_done'
       OR ((p_from IS NULL OR e.invoice_done_at >= p_from) AND (p_to IS NULL OR e.invoice_done_at < p_to))
     )
     AND (
       COALESCE(p_date_basis, 'mark_done') <> 'receipt'
       OR EXISTS (
         SELECT 1 FROM public.accounts_mechanical_payment_lines l
          WHERE l.reception_entry_id = e.id
            AND l.voided_at IS NULL
            AND l.payment_mode <> 'round_off'
            AND (p_payment_mode IS NULL OR l.payment_mode = public.accounts_normalize_mode(p_payment_mode))
            AND (p_from IS NULL OR public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) >= (p_from AT TIME ZONE 'Asia/Kolkata')::date)
            AND (p_to IS NULL OR public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) < (p_to AT TIME ZONE 'Asia/Kolkata')::date)
       )
     )
     AND (
       p_payment_mode IS NULL
       OR COALESCE(p_date_basis, 'mark_done') = 'receipt'
       OR EXISTS (
         SELECT 1 FROM public.accounts_mechanical_payment_lines l
          WHERE l.reception_entry_id = e.id
            AND l.voided_at IS NULL
            AND l.payment_mode = public.accounts_normalize_mode(p_payment_mode)
       )
     )
     AND (p_status IS NULL OR COALESCE(inv.payment_status, 'pending') = ANY (p_status))
     AND (p_desk_status IS NULL OR COALESCE(inv.desk_status, 'awaiting_payment')::text = ANY (p_desk_status))
     AND (p_sa IS NULL OR public.accounts_mechanical_sa_key(e.sa_employee_code, e.sa_display_name, e.sa_name) = p_sa)
     AND (
       public.accounts_search_pattern(p_search) IS NULL
       OR e.jc_number ILIKE public.accounts_search_pattern(p_search)
       OR e.reg_number ILIKE public.accounts_search_pattern(p_search)
       OR e.owner_name ILIKE public.accounts_search_pattern(p_search)
       OR inv.invoice_number ILIKE public.accounts_search_pattern(p_search)
     );
$$;

-- One case as JSON. p_with_status adds the status and button flags from accounts_row_status_internal().
CREATE FUNCTION public.accounts_mechanical_case_row_json(p_reception_entry_id bigint, p_with_status boolean DEFAULT true)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT to_jsonb(x) || CASE WHEN p_with_status
                             THEN jsonb_build_object('status', (SELECT to_jsonb(s) FROM public.accounts_row_status_internal(p_reception_entry_id) s))
                             ELSE '{}'::jsonb END
    FROM (
      SELECT
        e.id AS reception_entry_id, e.jc_number, e.reg_number, e.model, e.service_type,
        e.sa_name, e.sa_display_name, e.sa_employee_code, e.branch, e.owner_name, e.owner_phone,
        e.invoice_done_at, e.invoice_done_by, e.created_at,
        e.invoice_storage_path, e.invoice_file_name, e.invoice_drive_url, e.expected_invoice_amount,
        COALESCE(e.gate_pass_issued, false) AS gate_pass_issued, e.gate_pass_number,
        inv.invoice_number, inv.invoice_date, inv.billed_amount, inv.payment_status, inv.amount_received,
        GREATEST(COALESCE(inv.billed_amount, 0) - COALESCE(inv.amount_received, 0) - COALESCE(inv.round_off_amount, 0), 0)
          * CASE WHEN inv.billed_amount IS NULL THEN NULL ELSE 1 END AS remaining_amount,
        inv.payment_notes, inv.captured_by, inv.captured_at, inv.updated_at AS invoice_updated_at,
        COALESCE(inv.keep_on_credit, false) AS keep_on_credit,
        inv.keep_on_credit_reason, inv.keep_on_credit_approved_by, inv.keep_on_credit_approved_at,
        inv.keep_on_credit_revoked_by, inv.keep_on_credit_revoked_at,
        public.accounts_mechanical_invoice_gatepass_reason(
          inv.billed_amount, COALESCE(inv.amount_received, 0) + COALESCE(inv.round_off_amount, 0), COALESCE(inv.keep_on_credit, false),
          inv.keep_on_credit_reason, inv.keep_on_credit_approved_by, inv.keep_on_credit_approved_at
        ) AS gatepass_reason,
        inv.no_charge_reason, inv.no_charge_by_name, inv.no_charge_at,
        COALESCE(inv.desk_status, 'awaiting_payment') AS desk_status,
        COALESCE(inv.amount_received, 0) AS received_actual,
        COALESCE(inv.round_off_amount, 0) AS round_off_amount,
        (SELECT count(*) FROM public.accounts_mechanical_payment_lines l
          WHERE l.reception_entry_id = e.id AND l.voided_at IS NULL AND l.payment_mode <> 'round_off') AS receipt_line_count,
        COALESCE(inv.desk_status IN ('settled', 'settled_round_off') AND COALESCE(inv.amount_received, 0) > 0, false) AS can_receipt
      FROM public.service_reception_entries e
      LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = e.id
      WHERE e.id = p_reception_entry_id
    ) x;
$$;

CREATE FUNCTION public.list_accounts_mechanical_cases_v2(
  p_from timestamptz,
  p_to timestamptz,
  p_status text[] DEFAULT NULL,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_date_basis text DEFAULT 'mark_done',
  p_payment_mode text DEFAULT NULL,
  p_desk_status text[] DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_total bigint;
  v_rows jsonb;
  v_lines jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(p_date_basis, 'mark_done') NOT IN ('mark_done', 'receipt') THEN
    RAISE EXCEPTION 'p_date_basis must be mark_done or receipt' USING ERRCODE = '22023';
  END IF;

  WITH f AS MATERIALIZED (
    SELECT * FROM public.accounts_mechanical_filtered(p_from, p_to, p_status, p_sa, p_search, p_date_basis, p_payment_mode, p_desk_status)
  ), page AS (
    SELECT f.reception_entry_id, f.invoice_done_at
      FROM f
     ORDER BY f.invoice_done_at DESC NULLS LAST, f.reception_entry_id DESC
     LIMIT v_limit OFFSET v_offset
  )
  -- Status is joined here (not via p_with_status) so its plan is reused across the page:
  -- called inside the per-row function it is re-planned for every row (~1.3 ms each).
  SELECT (SELECT count(*) FROM f),
         COALESCE(jsonb_agg(public.accounts_mechanical_case_row_json(page.reception_entry_id, false)
                              || jsonb_build_object('status', to_jsonb(s))
                            ORDER BY page.invoice_done_at DESC NULLS LAST, page.reception_entry_id DESC), '[]'::jsonb)
    INTO v_total, v_rows
    FROM page
    CROSS JOIN LATERAL public.accounts_row_status_internal(page.reception_entry_id) s;

  -- Live (non-voided) payment lines of the rows on this page.
  SELECT COALESCE(jsonb_agg(public.accounts_line_json(l) ORDER BY l.id), '[]'::jsonb)
    INTO v_lines
    FROM public.accounts_mechanical_payment_lines l
   WHERE l.voided_at IS NULL
     AND l.reception_entry_id IN (SELECT (r->>'reception_entry_id')::bigint FROM jsonb_array_elements(v_rows) r);

  RETURN jsonb_build_object('rows', v_rows, 'lines', v_lines, 'total', COALESCE(v_total, 0), 'limit', v_limit, 'offset', v_offset);
END;
$$;

-- Tiles. Case tiles use cases Mark Done in the period; mode tiles use receipts dated in the period.
-- p_status / p_desk_status narrow only the mode tiles. 'desk' = counts per accounts_desk_status.
CREATE FUNCTION public.accounts_mechanical_summary(
  p_from timestamptz,
  p_to timestamptz,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_status text[] DEFAULT NULL,
  p_desk_status text[] DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_cases jsonb;
  v_desk jsonb;
  v_modes jsonb;
  v_from_d date := COALESCE((p_from AT TIME ZONE 'Asia/Kolkata')::date, '-infinity'::date);
  v_to_d date := COALESCE((p_to AT TIME ZONE 'Asia/Kolkata')::date, 'infinity'::date);
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  WITH c AS (
    SELECT inv.billed_amount, COALESCE(inv.amount_received, 0) AS received, COALESCE(inv.round_off_amount, 0) AS round_off,
           inv.payment_status, COALESCE(inv.desk_status, 'awaiting_payment') AS desk_status,
           GREATEST(COALESCE(inv.billed_amount, 0) - COALESCE(inv.amount_received, 0) - COALESCE(inv.round_off_amount, 0), 0) AS outstanding
      FROM public.accounts_mechanical_filtered(p_from, p_to, NULL, p_sa, p_search, 'mark_done', NULL, NULL) f
      LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = f.reception_entry_id
  )
  SELECT jsonb_build_object(
           'count', count(*),
           'by_status', jsonb_build_object(
             'pending', count(*) FILTER (WHERE COALESCE(payment_status, 'pending') = 'pending'),
             'partial', count(*) FILTER (WHERE payment_status = 'partial'),
             'received', count(*) FILTER (WHERE payment_status = 'received'),
             'not_received', count(*) FILTER (WHERE payment_status = 'not_received')
           ),
           'billed', COALESCE(round(sum(billed_amount), 2), 0),
           'received', COALESCE(round(sum(received), 2), 0),
           'remaining', COALESCE(round(sum(outstanding), 2), 0),
           'round_off', COALESCE(round(sum(round_off), 2), 0),
           'on_credit_count', count(*) FILTER (WHERE desk_status = 'on_credit'),
           'on_credit_amount', COALESCE(round(sum(outstanding) FILTER (WHERE desk_status = 'on_credit'), 2), 0)
         ),
         (SELECT jsonb_object_agg(s, COALESCE(n, 0))
            FROM unnest(enum_range(NULL::public.accounts_desk_status)) s
            LEFT JOIN (SELECT desk_status, count(*) n FROM c GROUP BY desk_status) d ON d.desk_status = s)
    INTO v_cases, v_desk
    FROM c;

  SELECT jsonb_build_object(
           'cash', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'cash'), 2), 0),
           'upi', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'upi'), 2), 0),
           'card', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'card'), 2), 0),
           'neft', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'neft'), 2), 0),
           'cheque', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'cheque'), 2), 0),
           'legacy', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'legacy'), 2), 0)
         )
    INTO v_modes
    FROM public.accounts_mechanical_payment_lines l
   WHERE public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) >= v_from_d
     AND public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) < v_to_d
     AND l.voided_at IS NULL
     AND l.payment_mode <> 'round_off'
     AND EXISTS (
       SELECT 1 FROM public.accounts_mechanical_filtered(NULL, NULL, p_status, p_sa, p_search, 'mark_done', NULL, p_desk_status) f
        WHERE f.reception_entry_id = l.reception_entry_id
     );

  RETURN v_cases || jsonb_build_object('desk', v_desk, 'modes', v_modes);
END;
$$;

-- Export: whole filtered set + live payment lines (voided lines excluded, round-off kept as mode round_off).
CREATE FUNCTION public.export_accounts_mechanical_cases(
  p_from timestamptz,
  p_to timestamptz,
  p_status text[] DEFAULT NULL,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_date_basis text DEFAULT 'mark_done',
  p_payment_mode text DEFAULT NULL,
  p_desk_status text[] DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_max constant integer := 20000;
  v_total bigint;
  v_cases jsonb;
  v_lines jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_total
    FROM public.accounts_mechanical_filtered(p_from, p_to, p_status, p_sa, p_search, p_date_basis, p_payment_mode, p_desk_status);
  IF v_total > v_max THEN
    RAISE EXCEPTION 'export too large (% rows); narrow the period or filters (max %)', v_total, v_max USING ERRCODE = '54000';
  END IF;

  WITH f AS MATERIALIZED (
    SELECT * FROM public.accounts_mechanical_filtered(p_from, p_to, p_status, p_sa, p_search, p_date_basis, p_payment_mode, p_desk_status)
  )
  SELECT
    (SELECT COALESCE(jsonb_agg(public.accounts_mechanical_case_row_json(f.reception_entry_id, false)
                               ORDER BY f.invoice_done_at DESC NULLS LAST, f.reception_entry_id DESC), '[]'::jsonb) FROM f),
    (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.reception_entry_id, l.posted_at, l.id), '[]'::jsonb)
       FROM public.accounts_mechanical_payment_lines l
       JOIN f ON f.reception_entry_id = l.reception_entry_id
      WHERE l.voided_at IS NULL)
    INTO v_cases, v_lines;

  RETURN jsonb_build_object('cases', v_cases, 'lines', v_lines, 'total', v_total);
END;
$$;

-- ── Grants ──────────────────────────────────────────────────────────────────
DO $$
DECLARE
  f text;
BEGIN
  -- Internal: not callable from the app.
  FOREACH f IN ARRAY ARRAY[
    'public.accounts_require_modify()',
    'public.accounts_status_json(bigint)',
    'public.accounts_credit_check_internal(bigint,numeric,date,bigint)',
    'public.accounts_trg_mirror_keep_on_credit()',
    'public.accounts_notify_credit_rejected(public.accounts_credit_requests)',
    'public.accounts_write_gatepass_payload(bigint,text,public.accounts_gatepass_reason)',
    'public.accounts_gatepass_json(bigint)',
    'public.accounts_mechanical_filtered(timestamptz,timestamptz,text[],text,text,text,text,text[])',
    'public.accounts_mechanical_case_row_json(bigint,boolean)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;

  -- API: signed-in users only; each function checks its own permission.
  FOREACH f IN ARRAY ARRAY[
    'public.accounts_credit_check(bigint,numeric,date)',
    'public.accounts_capture_payment(bigint,jsonb,text)',
    'public.accounts_void_payment_line(bigint,text)',
    'public.list_accounts_payment_lines(bigint)',
    'public.accounts_set_no_charge(bigint,text)',
    'public.accounts_request_credit(bigint,numeric,text,text,date)',
    'public.accounts_decide_credit(bigint,boolean,text)',
    'public.accounts_revoke_credit(bigint,text)',
    'public.accounts_log_followup(bigint,text,date)',
    'public.accounts_issue_gatepass(bigint)',
    'public.accounts_print_gatepass(bigint)',
    'public.accounts_cancel_gatepass(bigint,text)',
    'public.list_accounts_credit_requests(text,integer,integer)',
    'public.list_accounts_credit_ageing(text,boolean,integer,integer)',
    'public.list_accounts_audit_log(bigint,text,text,text,timestamptz,timestamptz,integer,integer)',
    'public.accounts_set_credit_limit(text,numeric,integer)',
    'public.accounts_set_customer(text,text,text,text,text,text)',
    'public.accounts_update_settings(numeric,numeric,integer,integer)',
    'public.accounts_my_permissions()',
    'public.list_accounts_mechanical_cases_v2(timestamptz,timestamptz,text[],text,text,integer,integer,text,text,text[])',
    'public.accounts_mechanical_summary(timestamptz,timestamptz,text,text,text[],text[])',
    'public.export_accounts_mechanical_cases(timestamptz,timestamptz,text[],text,text,text,text,text[])'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END;
$$;
