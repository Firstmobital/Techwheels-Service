-- Rollback DBL-0350 (restore DBL-0349 wake + triggers; does not revert agent provider bindings).
BEGIN;
DROP TRIGGER IF EXISTS ai_os_provider_account_wake ON public.ai_os_provider_accounts;
DROP FUNCTION IF EXISTS public.trg_ai_os_provider_account_wake();

-- Re-apply wake from 0349 migration text manually if needed — run 20261231810000 migration file wake section only.
COMMIT;