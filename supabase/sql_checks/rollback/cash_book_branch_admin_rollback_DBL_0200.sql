-- Rollback: Cash Book branch admin (DBL-0200).
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
--
-- Removes cash_book_create_branch / cash_book_delete_branch and restores cash_book_context exactly as
-- DBL-0198d defined it (no entry_count). Branches and voucher series created through the new function
-- are ordinary rows and stay. Branches already deleted are not restored: their last state is in
-- audit_logs (action cash_book_branch_deleted, details.branch / details.voucher_series).
-- Frontend: revert the Settings "Add branch" series table and "Remove branch" button in the same release.

BEGIN;

DROP FUNCTION IF EXISTS public.cash_book_create_branch(text, numeric, date, date, numeric, text, jsonb);
DROP FUNCTION IF EXISTS public.cash_book_delete_branch(text, text);

CREATE OR REPLACE FUNCTION public.cash_book_context()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
  SELECT jsonb_build_object(
    'today', public.cash_book_today(),
    'is_admin', public.is_admin(),
    'can_view', public.has_module_view('cash_book'),
    'branches', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'branch', b.branch,
               'opening_balance', b.opening_balance,
               'opening_date', b.opening_date,
               'auto_post_from', b.auto_post_from,
               'holding_limit', b.holding_limit,
               'default_bank_account', b.default_bank_account,
               'is_active', b.is_active,
               'cash_in_hand', public.cash_book_cash_in_hand(b.branch),
               'can_post', public.cash_book_can_post(b.branch),
               'voucher_series', (
                 SELECT jsonb_agg(jsonb_build_object(
                          'voucher_type', s.voucher_type, 'prefix', s.prefix, 'next_no', s.next_no,
                          'pad_width', s.pad_width,
                          'next_voucher', public.cash_book_format_voucher(s.prefix, s.next_no, s.pad_width),
                          'max_used', public.cash_book_max_used_voucher_no(s.branch, s.prefix))
                          ORDER BY s.voucher_type)
                   FROM public.cash_book_voucher_series s WHERE s.branch = b.branch)
             ) ORDER BY b.branch)
        FROM public.cash_book_branches b
       WHERE public.has_module_view('cash_book')
         AND (b.branch IN (SELECT public.cash_book_user_branches())
              OR (public.is_admin()))
    ), '[]'::jsonb),
    'heads', COALESCE((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.sort_order, h.name) FROM public.cash_book_heads h
                        WHERE public.has_module_view('cash_book')), '[]'::jsonb),
    'sources', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.sort_order, s.name) FROM public.cash_receipt_sources s
                          WHERE public.has_module_view('cash_book')), '[]'::jsonb)
  )
$function$

;

REVOKE ALL ON FUNCTION public.cash_book_context() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cash_book_context() TO authenticated;

COMMIT;
