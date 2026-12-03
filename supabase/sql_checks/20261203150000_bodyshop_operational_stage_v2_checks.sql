-- Execution: This file can be run in one go.
-- BODYSHOP-QUEUE-RULES-v2 column + function checks (post-apply).

SELECT EXISTS (
  SELECT 1
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'bodyshop_repair_cards'
    AND column_name = 'operational_stage'
) AS bodyshop_operational_stage_column;

SELECT rule_version, is_active
FROM public.bodyshop_stage_rule_versions
WHERE rule_version IN ('BODYSHOP-QUEUE-RULES-v1', 'BODYSHOP-QUEUE-RULES-v2')
ORDER BY rule_version;

SELECT EXISTS (
  SELECT 1
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'bodyshop_apply_operational_stage'
) AS bodyshop_apply_operational_stage_fn;