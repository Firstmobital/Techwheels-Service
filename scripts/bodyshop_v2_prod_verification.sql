-- Execution: This file can be run in one go.
-- BODYSHOP-QUEUE-RULES-v2 production verification metrics (before/after compare).

SELECT count(*)::int AS active_repair_cards
FROM public.bodyshop_repair_cards
WHERE overall_status = 'active';

SELECT count(*)::int AS active_multi_pending_projection
FROM (
  SELECT p.repair_card_id
  FROM public.bodyshop_stage_worklist_projection p
  JOIN public.bodyshop_repair_cards c ON c.id = p.repair_card_id
  WHERE c.overall_status = 'active' AND p.is_pending = true
  GROUP BY p.repair_card_id
  HAVING count(*) > 1
) t;

SELECT count(*)::int AS active_zero_pending_projection
FROM public.bodyshop_repair_cards c
WHERE c.overall_status = 'active'
  AND NOT EXISTS (
    SELECT 1 FROM public.bodyshop_stage_worklist_projection p
    WHERE p.repair_card_id = c.id AND p.is_pending = true
  );

-- Active cards where operational stage expects work but projection has no matching pending (should be 0).
SELECT count(*)::int AS active_true_misaligned
FROM public.bodyshop_repair_cards c
WHERE c.overall_status = 'active'
  AND c.operational_stage IS NOT NULL
  AND c.operational_stage < 18
  AND NOT EXISTS (
    SELECT 1 FROM public.bodyshop_stage_worklist_projection p
    WHERE p.repair_card_id = c.id AND p.is_pending = true AND p.stage_no = c.operational_stage
  );

SELECT count(*)::int AS active_terminal_stage18_no_pending
FROM public.bodyshop_repair_cards c
WHERE c.overall_status = 'active'
  AND c.operational_stage = 18
  AND NOT EXISTS (
    SELECT 1 FROM public.bodyshop_stage_worklist_projection p
    WHERE p.repair_card_id = c.id AND p.is_pending = true
  );

SELECT count(*)::int AS active_cards_missing_operational_stage
FROM public.bodyshop_repair_cards
WHERE overall_status = 'active' AND operational_stage IS NULL;

SELECT rule_version, is_active
FROM public.bodyshop_stage_rule_versions
WHERE rule_version LIKE 'BODYSHOP-QUEUE-RULES-v%'
ORDER BY rule_version;

SELECT EXISTS (
  SELECT 1 FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  WHERE c.relname = 'bodyshop_repair_cards'
    AND t.tgname = 'trg_bodyshop_operational_stage_v2_field_guard'
) AS field_guard_trigger;