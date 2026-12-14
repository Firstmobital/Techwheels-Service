-- DBL-0225. Remove TRUNCATE on public.bodyshop_settlements from signed-in users (authenticated).
--
-- TRUNCATE skips row-level security and empties the whole table. No app code or database
-- function truncates this table (all writers are SECURITY DEFINER functions owned by postgres,
-- which are not affected by this grant). Follows DBL-0224, which removed anon's write grants.
-- No table, column, data, read or normal save change.
--
-- Rollback:
--   GRANT TRUNCATE ON public.bodyshop_settlements TO authenticated;

REVOKE TRUNCATE ON public.bodyshop_settlements FROM authenticated;
