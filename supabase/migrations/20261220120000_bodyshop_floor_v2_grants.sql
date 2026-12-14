-- =============================================================================
-- Bodyshop Floor v2 — grants fix (DBL-0212). Needs DBL-0207 and DBL-0210.
--
-- Applied to production 2026-12-13 (bodyshop_floor_v2_grants_DBL_0212), to fix
-- "permission denied for function bodyshop_floor_slots" on the Floor board.
--
-- DBL-0207 revoked EXECUTE on bodyshop_floor_slots / bodyshop_floor_active_step from
-- authenticated (only SECURITY DEFINER functions called them then). DBL-0210 calls them from
-- functions that run with the caller's rights, so row security on cards keeps working:
-- bodyshop_floor_board / bodyshop_floor_status / bodyshop_floor_status_of / bodyshop_floor_history_for
-- and the BEFORE trigger trg_bodyshop_floor_job_order (any floor save by a signed-in user).
-- Both functions only reshape the assignment row they are given; they read no table.
-- Rollback: REVOKE EXECUTE ... FROM authenticated (breaks the Floor board and floor saves).
-- =============================================================================

GRANT EXECUTE ON FUNCTION public.bodyshop_floor_slots(public.bodyshop_assignments) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_active_step(public.bodyshop_assignments) TO authenticated;
