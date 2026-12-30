-- Paired read-only verification checks for DBL-0364 (TMI Claim Status Import & Mismatch Review).
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.

-- 1. Verify tables exist and RLS is enabled.
SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('tmi_claim_status_uploads', 'tmi_claim_status_records')
ORDER BY c.relname;

-- 2. Verify indexes exist on tmi_claim_status_records and tmi_claim_status_uploads.
SELECT
  tablename,
  indexname
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('tmi_claim_status_uploads', 'tmi_claim_status_records')
ORDER BY tablename, indexname;

-- 3. Verify functions exist and anon/PUBLIC do not have EXECUTE.
SELECT
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS args,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_can_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_can_exec
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'tmi_claim_status_can_view',
    'tmi_claim_status_can_manage',
    'tmi_clean_token',
    'tmi_normalize_policy_no',
    'tmi_is_our_workshop',
    'apply_tmi_claim_status_import',
    'list_tmi_claim_status_mismatches',
    'correct_bodyshop_record_from_tmi'
  )
ORDER BY p.proname;

-- 4. Verify pure helper behavior.
SELECT
  public.tmi_clean_token('`80000031250950174292') = '80000031250950174292' AS clean_backtick_ok,
  public.tmi_clean_token('`') IS NULL AS lone_backtick_null_ok,
  public.tmi_normalize_policy_no('`3001/O/TMP-100540890/00/000') = '3001OTMP10054089000000' AS policy_norm_ok,
  public.tmi_is_our_workshop('`300084001', 'FIRST MOBITAL PVT LTD') AS our_workshop_ok,
  NOT public.tmi_is_our_workshop('`300437002', 'AUTOPLEX AV') AS other_workshop_ok;

-- 5. Verify RLS policies exist.
SELECT
  tablename,
  policyname,
  cmd,
  roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('tmi_claim_status_uploads', 'tmi_claim_status_records')
ORDER BY tablename, policyname;
