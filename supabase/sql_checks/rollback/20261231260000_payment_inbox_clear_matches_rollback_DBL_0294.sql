-- Rollback of DBL-0294. Entries already posted stay; undo them in the Payment Inbox if needed.
BEGIN;
DROP FUNCTION IF EXISTS public.payment_inbox_apply_clear_matches(integer[]);
DROP FUNCTION IF EXISTS public.payment_inbox_clear_matches();
DROP FUNCTION IF EXISTS public._payment_inbox_clear_matches();
COMMIT;
