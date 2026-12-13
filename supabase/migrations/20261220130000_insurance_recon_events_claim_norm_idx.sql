-- =============================================================================
-- Index for claim-number lookups on insurance_recon_events (DBL-0213).
--
-- Applied to production 2026-12-13 (insurance_recon_events_claim_norm_idx_DBL_0213).
--
-- list_bodyshop_claim_intimation_mismatch checks, for each flagged card, whether its claim no. is in
-- insurance_recon_events (claim_norm = normalize_insurance_claim_no(...)) up to six times. With no
-- index each check scanned the whole table (~7,000 rows), so the function took ~8.5 s and hit the
-- statement timeout. That made bodyshop_step_data_problems (Repair Tracker data-problem count,
-- Manager control) fail and the Repair Tracker page wait ~9 s before showing.
-- Additive only: no data or function changes. Rollback: DROP INDEX public.insurance_recon_events_claim_norm_idx;
-- =============================================================================

CREATE INDEX IF NOT EXISTS insurance_recon_events_claim_norm_idx
  ON public.insurance_recon_events (claim_norm);
