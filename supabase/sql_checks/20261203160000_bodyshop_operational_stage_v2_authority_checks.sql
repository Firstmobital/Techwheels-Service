-- Execution: This file can be run in one go.
-- BODYSHOP-QUEUE-RULES-v2 authority checks (post 20261203150000 + 20261203160000).

SELECT is_active AS v2_active
FROM public.bodyshop_stage_rule_versions
WHERE rule_version = 'BODYSHOP-QUEUE-RULES-v2';

SELECT is_active AS v1_inactive
FROM public.bodyshop_stage_rule_versions
WHERE rule_version = 'BODYSHOP-QUEUE-RULES-v1';

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'bodyshop_resolve_operational_stage'
) AS resolve_fn;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'bodyshop_v2_stage_done'
) AS v2_stage_done_fn;

-- Active cards: at most one pending projection row each (v2 mutex)
SELECT count(*) AS active_cards_with_multi_pending
FROM (
  SELECT p.repair_card_id
  FROM public.bodyshop_stage_worklist_projection p
  JOIN public.bodyshop_repair_cards c ON c.id = p.repair_card_id
  WHERE c.overall_status = 'active' AND p.is_pending = true
  GROUP BY p.repair_card_id
  HAVING count(*) > 1
) x;

-- Sample: operational_stage aligned with sole pending when active
SELECT count(*) AS misaligned_active
FROM public.bodyshop_repair_cards c
WHERE c.overall_status = 'active'
  AND EXISTS (
    SELECT 1 FROM public.bodyshop_stage_worklist_projection p
    WHERE p.repair_card_id = c.id AND p.is_pending = true AND p.stage_no <> COALESCE(c.operational_stage, c.current_stage)
  );

SELECT pg_get_functiondef('public.customer_bodyshop_effective_stage(public.bodyshop_repair_cards)'::regprocedure)
  LIKE '%operational_stage%' AS customer_effective_uses_operational;