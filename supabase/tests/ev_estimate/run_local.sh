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
# DBL-0333: nearby labour rates, twice, and back to the same text
text() { psql -d "$DB" -X -q -At -c "SELECT md5(instructions) FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001'"; }
N=supabase/migrations/20261231620000_ai_os_ev_estimate_nearby_labour_DBL_0333.sql
A=$(text); run "$N"; B=$(text); run "$N"; [ "$A" != "$B" ] && [ "$B" = "$(text)" ] || { echo "DBL-0333 failed"; exit 1; }
# DBL-0335: paint type, twice, and back
P=supabase/migrations/20261231640000_ai_os_ev_estimate_paint_type_DBL_0335.sql
run "$P"; C=$(text); run "$P"; [ "$B" != "$C" ] && [ "$C" = "$(text)" ] || { echo "DBL-0335 failed"; exit 1; }
run supabase/tests/ev_estimate/20_paint.test.sql
# DBL-0336: consumables and remove & refit, twice, and back
Q=supabase/migrations/20261231650000_ai_os_estimate_consumables_refit_DBL_0336.sql
run "$Q"; D=$(text); run "$Q"; [ "$C" != "$D" ] && [ "$D" = "$(text)" ] || { echo "DBL-0336 failed"; exit 1; }
run supabase/sql_checks/rollback/ai_os_estimate_consumables_refit_rollback_DBL_0336.sql
[ "$C" = "$(text)" ] || { echo "DBL-0336 rollback failed"; exit 1; }
run supabase/sql_checks/rollback/ai_os_ev_estimate_paint_type_rollback_DBL_0335.sql
[ "$B" = "$(text)" ] || { echo "DBL-0335 rollback failed"; exit 1; }
echo "ok  paint type and rollback"
run supabase/sql_checks/rollback/ai_os_ev_estimate_nearby_labour_rollback_DBL_0333.sql
[ "$A" = "$(text)" ] || { echo "DBL-0333 rollback failed"; exit 1; }
echo "ok  nearby labour rates and rollback"
run supabase/sql_checks/rollback/ai_os_ev_estimate_employee_rollback_DBL_0329.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF (SELECT ev_agent_id FROM public.bodyshop_ai_estimate_settings WHERE id = 1) IS NOT NULL
     OR to_regprocedure('public.bodyshop_ai_ev_parts(uuid,text,text[],text)') IS NOT NULL
     OR NOT (SELECT archived FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001') THEN RAISE EXCEPTION 'rollback is not complete'; END IF;
END $$;
SQL
echo "ok  rollback"
