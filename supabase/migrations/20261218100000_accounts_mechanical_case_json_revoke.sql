-- Security fix: accounts_mechanical_case_json(bigint) is SECURITY DEFINER with no permission check and
-- returns the owner's name and phone for any job card. It was executable by every signed-in user,
-- so anyone logged in (any module) could read customer phone numbers by calling it directly.
--
-- Nothing in the web or mobile app calls it. Its only callers are other SECURITY DEFINER RPCs
-- (add/update/delete_accounts_mechanical_payment, set_accounts_mechanical_keep_on_credit,
-- set_accounts_mechanical_pending_remark, upsert_accounts_mechanical_invoice). They run as the
-- function owner, check their own permissions first, and keep working after this REVOKE.
-- The function itself is not changed.

REVOKE EXECUTE ON FUNCTION public.accounts_mechanical_case_json(bigint) FROM PUBLIC, anon, authenticated;
