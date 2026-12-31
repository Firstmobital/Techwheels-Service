#!/usr/bin/env bash
# DBL-0373 on a throwaway LOCAL Postgres database, on top of the Bodyshop test database (it is built first).
# Never point this at production. Connection: the usual libpq variables.
set -euo pipefail
cd "$(dirname "$0")/../../.."
bash supabase/tests/bodyshop_steps/run_local.sh | tail -1
DB="ai_invoice_test"
psql -d postgres -X -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB TEMPLATE bodyshop_steps_test"
run() { psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f "$1"; }
M=supabase/migrations/20261232060000_bodyshop_ai_invoice_DBL_0373.sql
R=supabase/sql_checks/rollback/bodyshop_ai_invoice_rollback_DBL_0373.sql
run supabase/tests/ai_invoice/00_stub.sql
run "$M"; run "$M" # safe to re-run
N=supabase/migrations/20261232080000_bodyshop_ai_invoice_tracker_facts_DBL_0381.sql
run "$N"; run "$N"
P=supabase/migrations/20261232094000_bodyshop_ai_invoice_pv_insurers_DBL_0384.sql
run "$P"; run "$P"
C=supabase/migrations/20261232150000_bodyshop_ai_invoice_cash_save_DBL_0388.sql
run "$C"; run "$C"
run supabase/tests/ai_invoice/10_ai_invoice.test.sql
echo "ok  AI invoice"
run supabase/sql_checks/rollback/bodyshop_ai_invoice_tracker_facts_rollback_DBL_0381.sql
run "$R"
psql -d "$DB" -X -q -At -v ON_ERROR_STOP=1 -c "SELECT 1/(CASE WHEN to_regclass('public.bodyshop_ai_invoices') IS NULL AND to_regprocedure('public.bodyshop_save_reinspection_extras(integer,boolean,numeric)') IS NOT NULL THEN 1 ELSE 0 END)" >/dev/null
echo "ok  rollback"
