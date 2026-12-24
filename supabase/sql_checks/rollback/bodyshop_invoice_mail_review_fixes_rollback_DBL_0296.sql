-- Rollback for DBL-0296. First switch automatic sending off:
UPDATE public.bodyshop_step_config SET surveyor_mail = surveyor_mail || '{"auto": false}' WHERE id = 1;
DROP FUNCTION IF EXISTS public.bodyshop_invoice_mail_reserve(integer, timestamptz);
-- Then run bodyshop_surveyor_email_pick from supabase/migrations/20261231270000_bodyshop_invoice_mail_DBL_0295.sql.
