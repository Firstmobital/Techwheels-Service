#!/usr/bin/env bash
# Applies the AI OS migrations to throwaway local Postgres databases and runs the RLS/RPC assertions.
# Usage: PGHOST=/path/to/socket PGPORT=5499 scripts/aiOs/testMigration.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=ai_os_test_$$; DB2=ai_os_order_$$; DB3=ai_os_local_$$
export PGUSER=${PGUSER:-postgres} PGOPTIONS="-c client_min_messages=warning"
trap 'for d in $DB $DB2 $DB3; do psql -q -d postgres -c "drop database if exists $d" >/dev/null; done' EXIT
for d in $DB $DB2 $DB3; do psql -q -d postgres -c "create database $d"; done
sql() { psql -q -X -o /dev/null -v ON_ERROR_STOP=1 -v fresh="${3:-false}" -d "$1" -f "$2" || { echo "FAILED: $2" >&2; exit 1; }; }
mig() { sql "$DB" "$(ls supabase/migrations/*_ai_os_"$1"_DBL_*.sql)"; }
check() { sql "$DB" "scripts/aiOs/$1-assertions.sql"; }

# 1. Step by step, with the assertions of each step.
sql "$DB" scripts/aiOs/migration-harness.sql; sql "$DB" scripts/aiOs/dispatch-harness.sql
mig agent_registry; mig platform; mig runner_dispatch; mig system_health
check migration; check dispatch; check security; check health
mig connector_config_guard; check connector-guard
mig provider_accounts; check provider-accounts

# 1b. Self-hosted inference on the platform migrations it builds on (no employee
# seeds): twice (idempotent), assertions, rollback, then forward again.
sql "$DB3" scripts/aiOs/migration-harness.sql; sql "$DB3" scripts/aiOs/dispatch-harness.sql
for n in agent_registry platform runner_dispatch system_health connector_config_guard provider_accounts openai_api_provider; do
  sql "$DB3" "$(ls supabase/migrations/*_ai_os_"$n"_DBL_*.sql)"
done
sql "$DB3" scripts/aiOs/provider-accounts-assertions.sql
M="$(ls supabase/migrations/*_ai_os_self_hosted_inference_DBL_*.sql)"
sql "$DB3" "$M"; sql "$DB3" "$M"
sql "$DB3" scripts/aiOs/self-hosted-assertions.sql
sql "$DB3" "$(ls supabase/sql_checks/rollback/*_ai_os_self_hosted_inference_rollback_DBL_*.sql)"
sql "$DB3" scripts/aiOs/self-hosted-rollback-assertions.sql
sql "$DB3" "$M"
M0341="$(ls supabase/migrations/*_ai_os_ollama_agent_host_DBL_0341.sql)"
sql "$DB3" "$M0341"; sql "$DB3" "$M0341"
sql "$DB3" scripts/aiOs/ollama-agent-host-assertions.sql
# DBL-0394: twice, a long instruction for our own servers only, rollback, forward again.
M0394="$(ls supabase/migrations/*_ai_os_self_hosted_no_limits_DBL_0394.sql)"
sql "$DB3" "$M0394"; sql "$DB3" "$M0394"
sql "$DB3" scripts/aiOs/self-hosted-no-limits-assertions.sql
sql "$DB3" supabase/sql_checks/rollback/ai_os_self_hosted_no_limits_rollback_DBL_0394.sql
sql "$DB3" "$M0394"
echo "Self-hosted inference migration tests passed"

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
sql "$DB2" supabase/sql_checks/regression/ai_os_provider_limit_retry_assertions.sql
echo "AI OS migration tests passed"
