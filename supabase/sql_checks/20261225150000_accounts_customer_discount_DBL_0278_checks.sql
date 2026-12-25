-- DBL-0278 customer discount — read-only checks
SELECT to_regclass('public.accounts_customer_discounts') IS NOT NULL AS table_exists;
SELECT EXISTS (
  SELECT 1 FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'accounts_mechanical_invoices' AND column_name = 'customer_discount_amount'
) AS mech_col_exists;
SELECT EXISTS (
  SELECT 1 FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'bodyshop_settlements' AND column_name = 'customer_discount_amount'
) AS bs_col_exists;
SELECT to_regprocedure('public.accounts_apply_customer_discount(text,bigint,numeric,text,text,text)') IS NOT NULL AS apply_rpc;
SELECT to_regprocedure('public.accounts_reverse_customer_discount(bigint,text)') IS NOT NULL AS reverse_rpc;
SELECT to_regprocedure('public.list_accounts_customer_discounts(text,bigint)') IS NOT NULL AS list_rpc;