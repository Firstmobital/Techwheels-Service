-- Rollback: Cash Book module (DBL-0197, 0197b, 0197c, 0197d)
-- Removes every cash book object and restores the original payroll_finalize_month /
-- payroll_unlock_month bodies (verified identical to production before DBL-0197 was applied).
--
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- (Sections 2-7 run in a single transaction.)
-- BEFORE running: export the cash book (Ledger → Excel) if its entries must be kept; they are dropped.
--
-- Payroll data after rollback:
--   * Salary recoveries made through the Cash Book stay as 'applied' schedule rows (valid in the
--     original payroll model), so recovered amounts from cash salaries are kept.
--   * Cash returns ("Staff advance returned") have no schedule row; section 1 lists them so they
--     can be re-entered in Payroll (e.g. as an applied schedule) before or after rollback.
--   * Advances issued from the Cash Book stay in payroll_advances with their schedules.

-- 1. Review first (read-only): live cash returns that will no longer count towards recovered_amount.
SELECT a.advance_id, pa.employee_code, sum(a.amount) AS cash_returned
  FROM public.cash_book_advance_allocations a
  JOIN public.payroll_advances pa ON pa.id = a.advance_id
 WHERE a.kind = 'cash_return' AND a.reversed_at IS NULL
 GROUP BY a.advance_id, pa.employee_code
 ORDER BY 2;

BEGIN;

-- 2. Stop following Accounts.
DROP TRIGGER IF EXISTS trg_cash_book_mechanical_line ON public.accounts_mechanical_payment_lines;
DROP TRIGGER IF EXISTS trg_cash_book_bodyshop_line ON public.bodyshop_settlement_lines;

-- 3. Restore the original payroll functions.
CREATE OR REPLACE FUNCTION public.payroll_finalize_month(p_month date, p_actor text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_month date := date_trunc('month', p_month)::date;
BEGIN
  IF NOT (public.is_admin() OR public.has_module_modify('payroll')) THEN
    RAISE EXCEPTION 'Unauthorized: payroll finalize requires modify permission';
  END IF;

  IF NOT public.is_admin() AND NOT public.payroll_has_security_grant() THEN
    RAISE EXCEPTION 'Unauthorized: payroll finalize requires security verification';
  END IF;

  IF public.payroll_is_month_finalized(v_month) THEN
    RAISE EXCEPTION 'Payroll month % is already finalized', v_month;
  END IF;

  INSERT INTO payroll_months (payroll_month, status, finalized_at, finalized_by, updated_at)
  VALUES (v_month, 'finalized', now(), p_actor, now())
  ON CONFLICT (payroll_month) DO UPDATE
  SET status = 'finalized', finalized_at = now(), finalized_by = p_actor,
      unlock_reason = NULL, unlocked_at = NULL, unlocked_by = NULL, updated_at = now();

  UPDATE payroll_advance_schedules pas
  SET applied_amount = pas.scheduled_amount, status = 'applied', updated_at = now()
  FROM payroll_entries pe
  WHERE pas.payroll_month = v_month
    AND pas.status = 'pending'
    AND pas.scheduled_amount > 0
    AND EXISTS (
      SELECT 1 FROM payroll_advances pa
      WHERE pa.id = pas.advance_id
        AND upper(trim(pa.employee_code)) = upper(trim(pe.employee_code))
        AND pe.payroll_month = v_month
        AND pe.advance_deduction >= pas.scheduled_amount
    );

  UPDATE payroll_advances pa
  SET recovered_amount = sub.total_applied,
      status = CASE WHEN sub.total_applied >= pa.original_amount THEN 'closed' ELSE pa.status END,
      updated_at = now()
  FROM (
    SELECT advance_id, sum(applied_amount) AS total_applied
    FROM payroll_advance_schedules
    WHERE status = 'applied'
    GROUP BY advance_id
  ) sub
  WHERE pa.id = sub.advance_id;

  RETURN jsonb_build_object('payroll_month', v_month, 'status', 'finalized');
END;
$function$
;

CREATE OR REPLACE FUNCTION public.payroll_unlock_month(p_month date, p_reason text, p_security_code text, p_actor text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_month date := date_trunc('month', p_month)::date;
  v_uid uuid := auth.uid();
  v_reason text := trim(coalesce(p_reason, ''));
BEGIN
  IF NOT (public.is_admin() OR public.has_module_delete('payroll')) THEN
    RAISE EXCEPTION 'Unauthorized: payroll unlock requires delete permission';
  END IF;

  IF v_reason = '' THEN
    RAISE EXCEPTION 'Unlock reason is required';
  END IF;

  -- Fresh code for every caller, including admin. Does not issue a draft-edit grant.
  PERFORM public.payroll_assert_security_code(p_security_code);

  IF NOT public.payroll_is_month_finalized(v_month) THEN
    RAISE EXCEPTION 'Payroll month % is not finalized', v_month;
  END IF;

  UPDATE public.payroll_advance_schedules
  SET status = 'pending',
      applied_amount = 0,
      updated_at = now()
  WHERE payroll_month = v_month
    AND status = 'applied';

  UPDATE public.payroll_advances pa
  SET recovered_amount = COALESCE(sub.total_applied, 0),
      status = CASE
        WHEN pa.status = 'cancelled' THEN pa.status
        WHEN COALESCE(sub.total_applied, 0) >= pa.original_amount THEN 'closed'
        WHEN pa.status = 'closed' AND COALESCE(sub.total_applied, 0) < pa.original_amount THEN 'active'
        ELSE pa.status
      END,
      updated_at = now()
  FROM (
    SELECT pas.advance_id,
           COALESCE(sum(pas.applied_amount) FILTER (WHERE pas.status = 'applied'), 0) AS total_applied
    FROM public.payroll_advance_schedules pas
    WHERE pas.advance_id IN (
      SELECT s2.advance_id
      FROM public.payroll_advance_schedules s2
      WHERE s2.payroll_month = v_month
    )
    GROUP BY pas.advance_id
  ) sub
  WHERE pa.id = sub.advance_id;

  UPDATE public.payroll_months
  SET status = 'draft',
      unlock_reason = v_reason,
      unlocked_at = now(),
      unlocked_by = p_actor,
      updated_at = now()
  WHERE payroll_month = v_month
    AND status = 'finalized';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payroll month % is not finalized', v_month;
  END IF;

  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (
    v_uid,
    'payroll_month_unlocked',
    'payroll_month',
    v_month::text,
    jsonb_build_object(
      'payroll_month', v_month,
      'reason', v_reason,
      'actor', p_actor,
      'previous_status', 'finalized',
      'resulting_status', 'draft'
    )
  );

  RETURN jsonb_build_object('payroll_month', v_month, 'status', 'draft');
END;
$function$
;

-- 4. Drop cash book functions (incl. payroll_advance_recompute added by DBL-0197c).
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND (p.proname LIKE 'cash\_book\_%' OR p.proname = 'payroll_advance_recompute')
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', f);
  END LOOP;
END $$;

-- 5. Drop the view, the payroll schedule columns and the tables.
DROP VIEW IF EXISTS public.cash_book_balance;
ALTER TABLE public.payroll_advance_schedules
  DROP COLUMN IF EXISTS cash_book_entry_id,
  DROP COLUMN IF EXISTS cash_book_inserted,
  DROP COLUMN IF EXISTS cash_book_prior_status,
  DROP COLUMN IF EXISTS cash_book_prior_scheduled;
DROP TABLE IF EXISTS public.cash_book_advance_allocations;
DROP TABLE IF EXISTS public.cash_book_entries;
DROP TABLE IF EXISTS public.cash_book_import_batches;
DROP TABLE IF EXISTS public.cash_book_voucher_series;
DROP TABLE IF EXISTS public.cash_receipt_sources;
DROP TABLE IF EXISTS public.cash_book_heads;
DROP TABLE IF EXISTS public.cash_book_branches;

-- 6. Recompute payroll recovered amounts the original way (applied schedules only).
UPDATE public.payroll_advances pa
   SET recovered_amount = COALESCE(sub.total_applied, 0),
       status = CASE
         WHEN pa.status = 'cancelled' THEN pa.status
         WHEN COALESCE(sub.total_applied, 0) >= pa.original_amount THEN 'closed'
         WHEN pa.status = 'closed' THEN 'active'
         ELSE pa.status END,
       updated_at = now()
  FROM (SELECT a.id, (SELECT sum(s.applied_amount) FROM public.payroll_advance_schedules s
                       WHERE s.advance_id = a.id AND s.status = 'applied') AS total_applied
          FROM public.payroll_advances a) sub
 WHERE pa.id = sub.id
   AND pa.recovered_amount IS DISTINCT FROM COALESCE(sub.total_applied, 0);

-- 7. Remove the module, its permissions and its nav-group placement.
DELETE FROM public.user_module_permissions WHERE module_id IN (SELECT id FROM public.modules WHERE name = 'cash_book');
DO $$
BEGIN
  IF to_regclass('public.nav_module_groups') IS NOT NULL THEN
    UPDATE public.nav_module_groups SET routes = array_remove(routes, '/cash-book') WHERE '/cash-book' = ANY(routes);
  END IF;
END $$;
DELETE FROM public.modules WHERE name = 'cash_book';

COMMIT;

-- 8. Frontend: revert the Cash Book commit (route /cash-book, src/pages/CashBookPage.tsx,
--    src/pages/cashbook/*, src/lib/api/cashBook.ts, src/lib/cashBook/core.ts) and the
--    getAdvanceDeductionForMonth change in src/lib/api/payroll.ts, then redeploy.
