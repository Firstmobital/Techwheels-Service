#!/usr/bin/env bash
# Applies the AI OS migrations to throwaway local Postgres databases and runs the RLS/RPC assertions.
# Usage: PGHOST=/path/to/socket PGPORT=5499 scripts/aiOs/testMigration.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=ai_os_test_$$; DB2=ai_os_order_$$
export PGUSER=${PGUSER:-postgres} PGOPTIONS="-c client_min_messages=warning"
trap 'for d in $DB $DB2; do psql -q -d postgres -c "drop database if exists $d" >/dev/null; done' EXIT
for d in $DB $DB2; do psql -q -d postgres -c "create database $d"; done
sql() { psql -q -X -o /dev/null -v ON_ERROR_STOP=1 -v fresh="${3:-false}" -d "$1" -f "$2" || { echo "FAILED: $2" >&2; exit 1; }; }
mig() { sql "$DB" "$(ls supabase/migrations/*_ai_os_"$1"_DBL_*.sql)"; }
check() { sql "$DB" "scripts/aiOs/$1-assertions.sql"; }

# 1. Step by step, with the assertions of each step.
sql "$DB" scripts/aiOs/migration-harness.sql; sql "$DB" scripts/aiOs/dispatch-harness.sql
mig agent_registry; mig platform; mig runner_dispatch; mig system_health
check migration; check dispatch; check security; check health
mig connector_config_guard; check connector-guard
mig provider_accounts; check provider-accounts

# 2. Every migration in timestamp order on a fresh database: the state the CRM gets.
sql "$DB2" scripts/aiOs/migration-harness.sql; sql "$DB2" scripts/aiOs/dispatch-harness.sql
for m in supabase/migrations/*_ai_os_*_DBL_*.sql; do sql "$DB2" "$m"; done
sql "$DB2" scripts/aiOs/service-assertions.sql true
sql "$DB2" scripts/aiOs/connector-guard-assertions.sql
sql "$DB2" scripts/aiOs/provider-accounts-assertions.sql
sql "$DB2" scripts/aiOs/wake-assertions.sql
# Rollback of the wake signal, then forward again.
sql "$DB2" "$(ls supabase/sql_checks/rollback/*_ai_os_wake_signal_rollback_DBL_0289.sql)"
sql "$DB2" "$(ls supabase/migrations/*_ai_os_wake_signal_DBL_0289.sql)"
echo "AI OS migration tests passed"
