-- Rollback of DBL-0261. Deploy the screen of DBL-0260 first. `_payment_inbox_do_amount` may stay as it is
-- (it only reads one more kind of key); its older text is in 20261222210000_accounts_payment_inbox_DBL_0260.sql.
DROP FUNCTION IF EXISTS public.payment_inbox_mail(bigint);
DROP FUNCTION IF EXISTS public.payment_inbox_file_detail(integer);
