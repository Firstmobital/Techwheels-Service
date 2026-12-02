-- Employee Master: optional 10-digit mobile for staff WhatsApp / contact.
-- New columns on employee_master are not covered by the 20261125 column GRANT
-- snapshot — SELECT must be granted explicitly (see finance PD-19 checks).
--
-- ROLLBACK:
--   REVOKE SELECT (mobile_no) ON public.employee_master FROM authenticated;
--   ALTER TABLE public.employee_master DROP COLUMN IF EXISTS mobile_no;

ALTER TABLE public.employee_master
  ADD COLUMN IF NOT EXISTS mobile_no text;

ALTER TABLE public.employee_master
  DROP CONSTRAINT IF EXISTS employee_master_mobile_no_digits_chk;

ALTER TABLE public.employee_master
  ADD CONSTRAINT employee_master_mobile_no_digits_chk
  CHECK (mobile_no IS NULL OR mobile_no ~ '^[0-9]{10}$');

COMMENT ON COLUMN public.employee_master.mobile_no IS
  'Optional 10-digit Indian mobile for staff contact and WhatsApp. Blank stored as NULL.';

GRANT SELECT (mobile_no) ON public.employee_master TO authenticated;
