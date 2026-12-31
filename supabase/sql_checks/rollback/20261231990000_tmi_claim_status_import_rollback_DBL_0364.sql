-- Rollback script for DBL-0364 (TMI Claim Status Import & Mismatch Review).
-- Drops only objects created by 20261231990000_tmi_claim_status_import_DBL_0364.sql.

DROP FUNCTION IF EXISTS public.correct_bodyshop_record_from_tmi(integer, text, boolean, text, boolean, text, boolean, bigint, text);
DROP FUNCTION IF EXISTS public.list_tmi_claim_status_mismatches(text, boolean, boolean);
DROP FUNCTION IF EXISTS public.apply_tmi_claim_status_import(uuid, text, text, text, jsonb, text, integer);
DROP TABLE IF EXISTS public.tmi_claim_status_records;
DROP TABLE IF EXISTS public.tmi_claim_status_uploads;
DROP FUNCTION IF EXISTS public.tmi_is_our_workshop(text, text);
DROP FUNCTION IF EXISTS public.tmi_normalize_policy_no(text);
DROP FUNCTION IF EXISTS public.tmi_clean_token(text);
DROP FUNCTION IF EXISTS public.tmi_claim_status_can_manage();
DROP FUNCTION IF EXISTS public.tmi_claim_status_can_view();
