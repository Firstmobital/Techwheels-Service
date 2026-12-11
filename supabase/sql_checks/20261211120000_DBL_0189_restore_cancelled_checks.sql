-- Read-only: bodyshop_admin_restore_cancelled_repair exists and is admin-gated in source.
SELECT EXISTS (
  SELECT 1
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'bodyshop_admin_restore_cancelled_repair'
    AND pg_get_function_identity_arguments(p.oid) = 'p_repair_card_id integer'
) AS fn_exists;