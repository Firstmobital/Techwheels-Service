-- Pre/post apply checks for warranty_part_con_data (DBL-0206). Run on target DB before apply_migration.
SELECT 'table_exists' AS check_id,
       to_regclass('public.warranty_part_con_data') IS NOT NULL AS ok,
       'warranty_part_con_data present after apply' AS note
UNION ALL
SELECT 'helpers_set_updated_at',
       EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'set_updated_at'),
       'required trigger function'
UNION ALL
SELECT 'helpers_has_module_delete',
       EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'has_module_delete'),
       'required for delete policy'
UNION ALL
SELECT 'finance_helpers_optional',
       NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'finance_data_read_allowed')
         OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'finance_data_read_allowed'),
       'finance RLS migration 16143500 is no-op until helpers exist'
UNION ALL
SELECT 'unique_branch_portal_hash',
       COALESCE(
         (SELECT COUNT(*) = 1
          FROM pg_constraint
          WHERE conrelid = 'public.warranty_part_con_data'::regclass
            AND contype = 'u'
            AND pg_get_constraintdef(oid) LIKE '%branch%portal%source_row_hash%'),
         false
       ),
       'upsert on branch,portal,source_row_hash'
UNION ALL
SELECT 'anon_select_denied',
       COALESCE(
         (SELECT NOT has_table_privilege('anon', 'public.warranty_part_con_data', 'SELECT')),
         true
       ),
       'anon has no SELECT';