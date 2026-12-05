#!/usr/bin/env bash
# Apply migrations when `supabase db reset` fails host postgres login (SQLSTATE 28000).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_jmdndcphkmaljhwgzqxq}"
PGUSER="${SUPABASE_LOCAL_PGUSER:-supabase_admin}"
PGPASSWORD="${SUPABASE_LOCAL_PGPASSWORD:-postgres}"

psql_d() {
  docker exec -e PGPASSWORD="$PGPASSWORD" "$CONTAINER" psql -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 "$@"
}

apply_sql_file() {
  local f="$1"
  docker cp "$f" "$CONTAINER:/tmp/_mig_apply.sql"
  docker exec -e PGPASSWORD="$PGPASSWORD" "$CONTAINER" psql -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 -1 -f /tmp/_mig_apply.sql
}

echo "=== Reset public + migration tracking (container: $CONTAINER) ==="
psql_d -c "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO postgres, anon, authenticated, service_role;"
psql_d -c "CREATE SCHEMA IF NOT EXISTS supabase_migrations;"
psql_d -c "CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY);"
psql_d -c "TRUNCATE supabase_migrations.schema_migrations;"

echo "=== Auth + storage stubs for baseline migrations ==="
docker exec -i -e PGPASSWORD="$PGPASSWORD" "$CONTAINER" psql -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text);
CREATE TABLE IF NOT EXISTS storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text,
  name text
);
SQL

echo "=== Applying migrations ==="
count=0
fail=0
while IFS= read -r f; do
  ver=$(basename "$f" .sql)
  if [[ "$(psql_d -tAc "SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '${ver//\'/''}' LIMIT 1")" == "1" ]]; then
    continue
  fi
  echo ">> $ver"
  if apply_sql_file "$f"; then
    psql_d -c "INSERT INTO supabase_migrations.schema_migrations (version) VALUES ('$ver') ON CONFLICT DO NOTHING;"
    count=$((count + 1))
  else
    echo "FAILED: $f"
    fail=$((fail + 1))
    exit 1
  fi
done < <(find "$ROOT/supabase/migrations" -name '*.sql' | sort)

echo "Applied $count migrations (failures: $fail)"