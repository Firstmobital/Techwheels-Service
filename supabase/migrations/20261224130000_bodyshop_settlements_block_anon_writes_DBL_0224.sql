-- DBL-0224. Block writes to public.bodyshop_settlements from signed-out (anon) callers.
--
-- Before: anon held INSERT / UPDATE / DELETE / TRUNCATE on the table, and two policies
-- (bodyshop_settlements_insert_internal, bodyshop_settlements_update_internal) were granted
-- TO public with a `true` check, so anyone with the public API key could add or change
-- settlement rows through the REST API.
--
-- Nothing legitimate writes as anon:
--   * Every function that writes the table (upsert_bodyshop_settlement_header,
--     add_bodyshop_settlement_line, recalc_bodyshop_settlement, the insurance-recon and
--     DMS functions, ...) is SECURITY DEFINER owned by postgres, so it is not affected by
--     grants or policies.
--   * Web and mobile code only reads the table (select), as signed-in users.
--   * No edge function references it.
--
-- Changes (no table, column, data or read access change):
--   * REVOKE INSERT, UPDATE, DELETE, TRUNCATE from anon. anon keeps SELECT, which RLS
--     already denies (there is no anon read policy).
--   * The two `true` write policies now apply to service_role only (which has its own
--     all-access policy anyway). signed-in users have no INSERT/UPDATE grant, so nobody
--     who can write today loses access.
--
-- Rollback:
--   GRANT INSERT, UPDATE, DELETE, TRUNCATE ON public.bodyshop_settlements TO anon;
--   ALTER POLICY bodyshop_settlements_insert_internal ON public.bodyshop_settlements TO public;
--   ALTER POLICY bodyshop_settlements_update_internal ON public.bodyshop_settlements TO public;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.bodyshop_settlements FROM anon;

ALTER POLICY bodyshop_settlements_insert_internal ON public.bodyshop_settlements TO service_role;
ALTER POLICY bodyshop_settlements_update_internal ON public.bodyshop_settlements TO service_role;
