\set ON_ERROR_STOP on

-- Card 1592 (Bajaj OC4669): idempotent dry sync after double-post correction
SELECT (public.sync_bodyshop_insurance_recon_for_card(1592, true, false)->>'outcome') = 'skipped'
  OR (public.sync_bodyshop_insurance_recon_for_card(1592, true, false)->'gaps'->>'main')::numeric < 0.02
  AS card1592_no_live_gap;

SELECT component, round(sum(amount), 2) AS posted
FROM bodyshop_settlement_lines
WHERE repair_card_id = 1592 AND party = 'insurance' AND line_type = 'do_component' AND NOT is_reversed
GROUP BY 1 ORDER BY 1;

-- Golden regression
SELECT public.bodyshop_recon_scoped_advice_target('Tata AIG|TP20044608', 'MAIN') IS NOT NULL AS golden_main_tgt;

SELECT pg_get_functiondef(p.oid) LIKE '%insurance_recon_skip_auto_sync%'
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'refresh_insurance_recon_workbook_mailbox_population';

SELECT pg_get_functiondef(p.oid) LIKE '%v_structural_excess%'
  AND pg_get_functiondef(p.oid) LIKE '%insurance_recon_resolve_advice_utr%'
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'sync_bodyshop_insurance_recon_for_card';