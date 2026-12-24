-- DBL-0260-ACCOUNTS — Drop 9-arg overload of accounts_busy_payment_reconciliation_list (DBL-0253 added 10-arg; both caused RPC ambiguity).

BEGIN;

DROP FUNCTION IF EXISTS public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer
);

COMMIT;