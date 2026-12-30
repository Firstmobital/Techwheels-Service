-- Re-apply 20261231710000_bodyshop_recovery_insurance_email_DBL_0342.sql function bodies to undo 0342b logic only.
-- For full teardown use bodyshop_recovery_insurance_email_rollback_DBL_0342.sql

DROP FUNCTION IF EXISTS public.bodyshop_recovery_email_may_send(integer);
DROP FUNCTION IF EXISTS public._bodyshop_gmail_json_email(jsonb);