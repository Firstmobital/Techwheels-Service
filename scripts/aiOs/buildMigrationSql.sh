#!/usr/bin/env bash
# Prints every AI OS migration, in order, as ONE transaction that also records them in
# supabase_migrations.schema_migrations. Refuses to run when AI OS is already installed.
set -euo pipefail
cd "$(dirname "$0")/../.."
echo "begin;"
echo "set local lock_timeout = '10s';"
echo "do \$guard\$ begin if to_regclass('public.ai_control_agent_registry') is not null then raise exception 'AI OS is already installed'; end if; end \$guard\$;"
for f in supabase/migrations/*_ai_os_*_DBL_0250.sql; do
  b=$(basename "$f" .sql)
  cat "$f"; echo
  echo "reset search_path;"
  echo "insert into supabase_migrations.schema_migrations(version, name) values ('${b%%_*}', '${b#*_}');"
done
echo "commit;"
