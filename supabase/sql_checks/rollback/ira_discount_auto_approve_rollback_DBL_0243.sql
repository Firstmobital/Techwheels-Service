-- DBL-0243 rollback: restore the DBL-0239 ira_request_discount (every discount waits for a manager) and drop the setting.
-- Discounts already auto-approved stay approved (their audit rows say so); reject or cancel them by hand if needed.
BEGIN;
CREATE OR REPLACE FUNCTION public.ira_request_discount(p_renewal_id bigint, p_amount numeric, p_type text, p_reason text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l record; v_id bigint;
BEGIN
  PERFORM public.ira_assert(public.ira_can_enter(), 'Not allowed to request a discount');
  PERFORM public.ira_assert(p_type IN ('dealer_borne', 'insurer_authorised', 'write_off'), 'Choose a discount type');
  PERFORM public.ira_assert(length(btrim(coalesce(p_reason, ''))) > 0, 'Reason is required');
  SELECT * INTO l FROM public.ira_renewal_ledger WHERE id = p_renewal_id;
  PERFORM public.ira_assert(FOUND AND public.ira_can_see(l.owner_employee_code, l.created_by, l.branch), 'Case not found');
  PERFORM public.ira_assert(l.status NOT IN ('cancelled', 'replaced', 'closed'), 'Case not open');
  PERFORM public.ira_assert(l.verified_total > 0 OR l.reported > 0, 'A discount on balance needs a reported or verified payment');
  PERFORM public.ira_assert(coalesce(p_amount, 0) > 0 AND p_amount <= l.outstanding - l.discount_pending,
    format('Discount must be between 0 and the balance %s', l.outstanding - l.discount_pending));
  PERFORM public.ira_set_reason(p_reason);
  INSERT INTO public.ira_discounts (renewal_id, amount, discount_type, reason) VALUES (p_renewal_id, p_amount, p_type, p_reason) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
ALTER TABLE public.ira_settings DROP COLUMN IF EXISTS discount_auto_approve_pct;
COMMIT;
