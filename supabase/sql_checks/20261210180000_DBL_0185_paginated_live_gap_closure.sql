-- DBL-0185: single-page live gap apply (use shell loop with last_repair_card_id cursor).
-- Prod closure 2026-12-10: 9 live pages × 60 cards → 208 ledger_aligned; dry pagination → 0 gaps.

SELECT public.sync_bodyshop_insurance_recon_validated_gap_apply(false, true, 60, false, NULL) AS live_page_start;