#!/usr/bin/env bash
# DBL-0329 on a throwaway LOCAL Postgres database, on top of the Bodyshop test database (it is built first).
# Never point this at production. Connection: the usual libpq variables.
set -euo pipefail
cd "$(dirname "$0")/../../.."
bash supabase/tests/bodyshop_steps/run_local.sh | tail -2
DB="ev_estimate_test"
psql -d postgres -X -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB TEMPLATE bodyshop_steps_test"
run() { psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f "$1"; }
M=supabase/migrations/20261231580000_ai_os_ev_estimate_employee_DBL_0329.sql
run supabase/tests/ev_estimate/00_stub.sql
run "$M"; run "$M" # safe to re-run
run supabase/tests/ev_estimate/10_ev_parts.test.sql
run supabase/sql_checks/rollback/ai_os_ev_estimate_employee_rollback_DBL_0329.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF (SELECT ev_agent_id FROM public.bodyshop_ai_estimate_settings WHERE id = 1) IS NOT NULL
     OR to_regprocedure('public.bodyshop_ai_ev_parts(uuid,text,text[],text)') IS NOT NULL
     OR NOT (SELECT archived FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001') THEN RAISE EXCEPTION 'rollback is not complete'; END IF;
END $$;
SQL
echo "ok  rollback"
