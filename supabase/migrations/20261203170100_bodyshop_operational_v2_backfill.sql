-- BODYSHOP-QUEUE-RULES-v2 backfill — run after 20261203160000 (+ optional 20261203170000).
-- Execution: This file can be run in one go (may take several minutes on prod).

SELECT public.recompute_bodyshop_stage_worklist_projection_for_all_cards();