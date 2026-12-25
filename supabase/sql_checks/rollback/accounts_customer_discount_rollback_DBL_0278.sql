-- DBL-0278 rollback — drops customer discount objects (restore prior function bodies from migrations before DBL-0278).
-- After rollback, re-apply: 20261223150000_bodyshop_cash_settlement_customer_due_DBL_0272.sql,
-- 20261222120000_accounts_mechanical_null_voucher_repair_DBL_0251.sql (accounts_capture_payment),
-- 20261221171000_accounts_mechanical_recalc_auto_close_audit_fixup_DBL_0245.sql,
-- 20261214110000_accounts_desk_v2_rpcs.sql (accounts_mechanical_summary, case row json),
-- 20261213100000_accounts_desk_v2_perf.sql (accounts_mechanical_case_row_json original),
-- 20261222210000_accounts_payment_inbox_DBL_0260.sql (_payment_inbox_dues),
-- 20261214100000_accounts_desk_v2_model.sql (accounts_row_status_internal without discount).

BEGIN;

DROP FUNCTION IF EXISTS public.list_accounts_customer_discounts(text, bigint);
DROP FUNCTION IF EXISTS public.accounts_reverse_customer_discount(bigint, text);
DROP FUNCTION IF EXISTS public.accounts_apply_customer_discount(text, bigint, numeric, text, text, text);
DROP FUNCTION IF EXISTS public.accounts_actor_name();
DROP FUNCTION IF EXISTS public.accounts_customer_discount_sum(text, bigint);

DROP TABLE IF EXISTS public.accounts_customer_discounts;

ALTER TABLE public.accounts_mechanical_invoices DROP COLUMN IF EXISTS customer_discount_amount;
ALTER TABLE public.bodyshop_settlements DROP COLUMN IF EXISTS customer_discount_amount;

COMMIT;