-- DBL-0243 — Insurance Renewal Accounts: auto-approve small discounts on the balance.
-- Business rule (owner's decision, all discount types): when a discount is requested and the case's total
-- discount (already approved + this one) is at most ira_settings.discount_auto_approve_pct % of the policy
-- premium (default 10), it is approved at once by the system rule — no manager, no wait for bank
-- verification. Above the limit it stays 'pending' and follows the manager flow (ira_decide_discount,
-- unchanged). An approved discount reduces the balance (policy − received − approved discount).
-- The rule is deterministic (no AI); the audit trigger records the insert and the approval, with
-- decided_by NULL and decision_note naming the rule. Set the percentage to 0 to switch it off.
-- Additive and reversible: see supabase/sql_checks/rollback/ira_discount_auto_approve_rollback_DBL_0243.sql
BEGIN;

ALTER TABLE public.ira_settings
  ADD COLUMN IF NOT EXISTS discount_auto_approve_pct numeric(5,2) NOT NULL DEFAULT 10
  CHECK (discount_auto_approve_pct >= 0 AND discount_auto_approve_pct <= 100);

CREATE OR REPLACE FUNCTION public.ira_request_discount(p_renewal_id bigint, p_amount numeric, p_type text, p_reason text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l record; v_id bigint; v_pct numeric; v_limit numeric;
BEGIN
  PERFORM public.ira_assert(public.ira_can_enter(), 'Not allowed to request a discount');
  PERFORM public.ira_assert(p_type IN ('dealer_borne', 'insurer_authorised', 'write_off'), 'Choose a discount type');
  PERFORM public.ira_assert(length(btrim(coalesce(p_reason, ''))) > 0, 'Reason is required');
  -- lock the case first so two requests at the same time cannot both fit under the auto-approve limit
  PERFORM public.ira_lock_case(p_renewal_id);
  SELECT * INTO l FROM public.ira_renewal_ledger WHERE id = p_renewal_id;
  PERFORM public.ira_assert(FOUND AND public.ira_can_see(l.owner_employee_code, l.created_by, l.branch), 'Case not found');
  PERFORM public.ira_assert(l.status NOT IN ('cancelled', 'replaced', 'closed'), 'Case not open');
  PERFORM public.ira_assert(l.verified_total > 0 OR l.reported > 0, 'A discount on balance needs a reported or verified payment');
  PERFORM public.ira_assert(coalesce(p_amount, 0) > 0 AND p_amount <= l.outstanding - l.discount_pending,
    format('Discount must be between 0 and the balance %s', l.outstanding - l.discount_pending));
  PERFORM public.ira_set_reason(p_reason);
  INSERT INTO public.ira_discounts (renewal_id, amount, discount_type, reason) VALUES (p_renewal_id, p_amount, p_type, p_reason) RETURNING id INTO v_id;

  SELECT coalesce(discount_auto_approve_pct, 0) INTO v_pct FROM public.ira_settings WHERE id = 1;
  v_limit := round(coalesce(l.expected, 0) * coalesce(v_pct, 0) / 100, 2);
  IF v_limit > 0 AND l.discount_approved + p_amount <= v_limit THEN
    PERFORM public.ira_set_reason(format('Auto-approved: total discount within %s%% of premium', v_pct));
    UPDATE public.ira_discounts SET status = 'approved', decided_by = NULL, decided_at = now(),
      decision_note = format('Auto-approved: total discount %s within %s%% of premium (%s)', l.discount_approved + p_amount, v_pct, v_limit)
    WHERE id = v_id;
  END IF;
  RETURN v_id;
END $$;

COMMIT;
