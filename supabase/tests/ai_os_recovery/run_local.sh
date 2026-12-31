#!/usr/bin/env bash
# DBL-0378 on a throw-away local database: twice = safe to re-run, then its rollback.
set -euo pipefail
cd "$(dirname "$0")/../../.."
DB=ai_os_recovery_test
dropdb --if-exists "$DB"; createdb "$DB"; trap 'dropdb --if-exists "$DB"' EXIT
run() { psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f "$1"; }
M=supabase/migrations/20261232070000_ai_os_one_dms_session_and_recovery_DBL_0378.sql
R=supabase/sql_checks/rollback/ai_os_one_dms_session_and_recovery_rollback_DBL_0378.sql
run supabase/tests/ai_os_recovery/00_stub.sql
before=$(psql -d "$DB" -XAt -c "SELECT md5(prosrc) FROM pg_proc WHERE proname = 'ai_os_runner_claim_tasks'")
run "$M"; run "$M"
run supabase/tests/ai_os_recovery/10_recovery.test.sql
run "$R"
[ "$before" = "$(psql -d "$DB" -XAt -c "SELECT md5(prosrc) FROM pg_proc WHERE proname = 'ai_os_runner_claim_tasks'")" ] || { echo "rollback: claim function differs"; exit 1; }
[ "$(psql -d "$DB" -XAt -c "SELECT count(*) FROM public.before b JOIN public.ai_control_agent_registry a USING (id) WHERE md5(a.instructions) <> b.h")" = 0 ] || { echo "rollback: instructions differ"; exit 1; }
echo "ok  rollback"
