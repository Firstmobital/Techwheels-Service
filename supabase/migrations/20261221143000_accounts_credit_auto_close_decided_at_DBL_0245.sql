-- DBL-0245 — Accounts: full payment while credit is still awaiting approval.
--
-- Bug: accounts_mechanical_recalc auto-closes open credit requests when the invoice
-- settles, but for status = 'requested' it left decided_at NULL. That violates
-- accounts_credit_requests_decided (status must be 'requested', or decided_at set, or is_legacy).
--
-- Fix: when auto-closing, set decided_at := COALESCE(decided_at, clock_timestamp()) so
-- pending requests can close without implying manager approval (decided_by stays NULL;
-- closed_reason still records "paid in full before a decision").
--
-- Rollback: supabase/sql_checks/rollback/accounts_credit_auto_close_decided_at_rollback_DBL_0245.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.accounts_mechanical_recalc(p_reception_entry_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_inv public.accounts_mechanical_invoices%ROWTYPE;
  v_received numeric;
  v_round numeric;
  v_status text;
  r record;
BEGIN
  SELECT * INTO v_inv
    FROM public.accounts_mechanical_invoices
   WHERE reception_entry_id = p_reception_entry_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT COALESCE(sum(l.amount) FILTER (WHERE l.payment_mode <> 'round_off'), 0),
         COALESCE(sum(l.amount) FILTER (WHERE l.payment_mode = 'round_off'), 0)
    INTO v_received, v_round
    FROM public.accounts_mechanical_payment_lines l
   WHERE l.reception_entry_id = p_reception_entry_id
     AND l.voided_at IS NULL;

  -- Legacy payment_status keeps its meaning (round-off counts as settled).
  IF v_inv.billed_amount IS NULL THEN
    v_status := 'pending';
  ELSIF v_inv.billed_amount = 0 THEN
    v_status := 'received';
  ELSIF v_received + v_round <= 0 THEN
    v_status := 'pending';
  ELSIF v_received + v_round < v_inv.billed_amount THEN
    v_status := 'partial';
  ELSE
    v_status := 'received';
  END IF;

  SELECT * INTO r FROM public.accounts_row_status_internal(p_reception_entry_id);

  -- Paid in full → close the open credit request.
  IF r.status IN ('settled', 'settled_round_off') AND r.credit_request_id IS NOT NULL THEN
    UPDATE public.accounts_credit_requests
       SET status = 'closed',
           closed_at = clock_timestamp(),
           closed_reason = CASE WHEN r.credit_status = 'approved' THEN 'collected in full' ELSE 'paid in full before a decision' END,
           decided_at = COALESCE(decided_at, clock_timestamp())
     WHERE id = r.credit_request_id
       AND status IN ('requested', 'approved');
    IF FOUND THEN
      PERFORM public.accounts_audit('credit_request', r.credit_request_id::text, p_reception_entry_id, 'auto_close',
        jsonb_build_object('status', r.credit_status),
        jsonb_build_object('status', 'closed', 'desk_status', r.status));
    END IF;
  END IF;

  UPDATE public.accounts_mechanical_invoices
     SET amount_received = CASE WHEN v_received = 0 THEN NULL ELSE round(v_received, 2) END,
         round_off_amount = round(v_round, 2),
         payment_status = v_status,
         desk_status = r.status,
         desk_status_at = CASE WHEN desk_status IS DISTINCT FROM r.status THEN clock_timestamp() ELSE desk_status_at END,
         updated_at = now()
   WHERE id = v_inv.id
     AND (amount_received IS DISTINCT FROM CASE WHEN v_received = 0 THEN NULL ELSE round(v_received, 2) END
          OR round_off_amount IS DISTINCT FROM round(v_round, 2)
          OR payment_status IS DISTINCT FROM v_status
          OR desk_status IS DISTINCT FROM r.status);
END;
$$;

COMMIT;