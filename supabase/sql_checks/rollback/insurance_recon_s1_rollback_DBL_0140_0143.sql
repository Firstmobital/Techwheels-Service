-- Rollback S1 infrastructure (test on local/docker before production use).
-- Does not touch insurance_recon_events or claim_status financial columns.

DROP FUNCTION IF EXISTS public.insurance_recon_outstanding_authoritative(text);
DROP FUNCTION IF EXISTS public.insurance_recon_enqueue_recalc(text, text);
DROP FUNCTION IF EXISTS public.submit_insurance_recon_evidence_revision(jsonb);
DROP FUNCTION IF EXISTS public.insurance_recon_phase2_setting_enabled(text);

DROP TABLE IF EXISTS public.insurance_recon_recalc_queue;
DROP TABLE IF EXISTS public.insurance_recon_evidence_revisions;

DELETE FROM public.insurance_recon_settings WHERE key LIKE 'phase2_%';

DROP TABLE IF EXISTS public.insurance_recon_accounts_approvals;
DROP TABLE IF EXISTS public.insurance_recon_liability_versions;
DROP TABLE IF EXISTS public.insurance_recon_payment_component_classifications;