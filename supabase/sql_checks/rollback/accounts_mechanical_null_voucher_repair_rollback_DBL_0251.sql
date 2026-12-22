-- Rollback DBL-0251: restore accounts_capture_payment from DBL-0240 (data repair is not reversed here).
-- Apply: supabase/migrations/20261227100000_accounts_capture_extra_payment_DBL_0240.sql (function body only)

\i ../../migrations/20261227100000_accounts_capture_extra_payment_DBL_0240.sql