-- MANUAL ROLLBACK — do not run without owner authorization.
-- Prefer: set production_automation_reactivation_token, then call
--   insurance_recon_reactivate_production_automation(token) as service_role.
-- This rollback only clears the suspend flag and reschedules crons (no function body restore).

BEGIN;

UPDATE public.insurance_recon_settings
SET value = 'false', updated_at = now()
WHERE key = 'production_automation_suspended';

SELECT public.insurance_recon_reschedule_insurance_cron_dbl_0273();

COMMIT;