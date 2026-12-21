#!/usr/bin/env bash
# Apply DBL-0246 + sql_checks on an existing accounts_desk_test DB (from run_local.sh prerequisites).
# Does not touch production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PGPORT="${PGPORT:-54329}"
export PGHOST=127.0.0.1 PGPORT PGUSER=postgres PGDATABASE=accounts_desk_test
PSQL=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE")
echo "== apply DBL-0246 migration =="
"${PSQL[@]}" -f "$ROOT/supabase/migrations/20261231120000_accounts_busy_payment_export_DBL_0246.sql"
echo "== sql_checks DBL-0246 =="
"${PSQL[@]}" -f "$ROOT/supabase/sql_checks/20261231120000_accounts_busy_payment_export_DBL_0246_checks.sql"
echo "== DBL-0246 isolated checks OK =="