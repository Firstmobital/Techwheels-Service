#!/usr/bin/env bash
# Isolated LOCAL Accounts desk v2 regression (pgtap). Never point at production.
#
# 1. Throwaway Postgres (temp data dir on PGPORT, default 54329)
# 2. Load supabase/backups/full_metadata.sql (schema truth + DBL-0245)
# 3. Load 00_seed_synthetic.sql
# 4. Run 10_perf, 20_rls_visibility, 30_process_rpcs, 40_cleanup_report
#
# Usage: bash supabase/tests/accounts_desk/run_local.sh
# Requires: PostgreSQL 17+, pgtap, pgcrypto, uuid-ossp, pg_trgm (pg_cron optional)
set -euo pipefail
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
export LANG="${LANG:-en_US.UTF-8}"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT"

PG_BIN="${PG_BIN:-}"
if [[ -x /usr/local/opt/postgresql@17/bin/pg_ctl ]]; then
  PG_BIN=/usr/local/opt/postgresql@17/bin
else
  PG_BIN="$(dirname "$(command -v pg_ctl)")"
fi

PORT="${PGPORT:-54329}"
DATA_DIR="${ACCOUNTS_DESK_PGDATA:-$(mktemp -d)}"
export PGHOST=127.0.0.1 PGPORT="$PORT" PGUSER=postgres
PSQL=( "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 )
CREATEDB=( "$PG_BIN/createdb" )
DROPDB=( "$PG_BIN/dropdb" --if-exists )

cleanup() {
  if [[ -n "${SERVER_PID:-}" ]]; then
    "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m fast stop -w >/dev/null 2>&1 || true
  fi
  if [[ "${KEEP_PGDATA:-0}" != "1" ]] && [[ "$DATA_DIR" == /tmp/* ]]; then
    rm -rf "$DATA_DIR"
  fi
}
trap cleanup EXIT

if ! "$PG_BIN/pg_ctl" -D "$DATA_DIR" status >/dev/null 2>&1; then
  if [[ ! -f "$DATA_DIR/PG_VERSION" ]]; then
    "$PG_BIN/initdb" -D "$DATA_DIR" -U postgres --encoding=UTF8 --locale=en_US.UTF-8 >/dev/null
    echo "port = $PORT" >> "$DATA_DIR/postgresql.conf"
    echo "listen_addresses = '127.0.0.1'" >> "$DATA_DIR/postgresql.conf"
  fi
  "$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$DATA_DIR/server.log" start -w
  SERVER_PID=1
fi

"${DROPDB[@]}" accounts_desk_test >/dev/null 2>&1 || true
"${CREATEDB[@]}" accounts_desk_test
export PGDATABASE=accounts_desk_test

META="$ROOT/supabase/backups/full_metadata.sql"
if [[ ! -f "$META" ]]; then
  echo "FATAL: missing $META — run npm run db:backup:metadata first." >&2
  exit 1
fi

echo "== Supabase-like roles =="
ensure_role() {
  "${PSQL[@]}" -d accounts_desk_test -c "DO \$\$ BEGIN $1; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;" >/dev/null
}
ensure_role 'CREATE ROLE anon NOLOGIN'
ensure_role 'CREATE ROLE authenticated NOLOGIN'
ensure_role 'CREATE ROLE service_role NOLOGIN BYPASSRLS'
ensure_role 'CREATE ROLE supabase_auth_admin NOLOGIN'
ensure_role 'CREATE ROLE supabase_storage_admin NOLOGIN'
ensure_role 'CREATE ROLE dashboard_user NOLOGIN'
ensure_role 'CREATE ROLE supabase_functions_admin NOLOGIN'
ensure_role "CREATE ROLE supabase_admin LOGIN SUPERUSER PASSWORD 'postgres'"
ensure_role "CREATE ROLE authenticator NOINHERIT LOGIN PASSWORD 'postgres'"
"${PSQL[@]}" -d accounts_desk_test -c "CREATE SCHEMA IF NOT EXISTS cron; CREATE SCHEMA IF NOT EXISTS net;" >/dev/null

echo "== load schema from full_metadata.sql =="
# pg_dump restrict token and optional extensions not on vanilla Homebrew Postgres.
# Drop Supabase-managed extensions that are not on vanilla Homebrew Postgres.
# Grants at end of the dump reference Supabase-only roles; continue past those errors.
sed '/^\\restrict /d;/^\\unrestrict /d' "$META" \
  | grep -Ev 'CREATE EXTENSION IF NOT EXISTS (pg_cron|pg_net|supabase_vault)|COMMENT ON EXTENSION (pg_cron|pg_net|supabase_vault)' \
  | "$PG_BIN/psql" -X -v ON_ERROR_STOP=0 -d accounts_desk_test >/tmp/accounts_desk_meta_load.log 2>&1 || true
tail -3 /tmp/accounts_desk_meta_load.log
"${PSQL[@]}" -d accounts_desk_test -c \
  "SELECT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounts_mechanical_recalc') AS has_recalc,
          EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounts_capture_payment') AS has_capture;"

echo "== pgtap =="
if ! "${PSQL[@]}" -d accounts_desk_test -c "CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;" 2>/dev/null; then
  echo "FATAL: install pgtap (see supabase/tests/accounts_desk/README or build from github.com/theory/pgtap)" >&2
  exit 1
fi

# Seed uses auth.users rows; metadata dump defines auth but seed re-inserts personas.
echo "== minimal auth.users columns for seed (if dump shape differs) =="
"${PSQL[@]}" -d accounts_desk_test -c "
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS confirmation_token text DEFAULT '';
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS recovery_token text DEFAULT '';
" 2>/dev/null || true

echo "== synthetic seed =="
# Seed uses TEMP ... ON COMMIT DROP; must run as one transaction (see psql -1).
"$PG_BIN/psql" -X -1 -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PORT" -U "$PGUSER" -d accounts_desk_test <<'SEED'
SET search_path TO public, extensions, auth;
\ir supabase/tests/accounts_desk/00_seed_synthetic.sql
SEED

echo "== accounts desk prerequisites =="
"${PSQL[@]}" -d accounts_desk_test <<'SQL'
-- Module keys from accounts_desk v2 (metadata dump is schema-only; seed does not list these).
SELECT setval(pg_get_serial_sequence('public.modules', 'id'),
              GREATEST((SELECT COALESCE(max(id), 1) FROM public.modules),
                       (SELECT last_value FROM public.modules_id_seq)));
INSERT INTO public.modules (name, label, description, route, sort_order, is_active)
VALUES
  ('accounts_credit_approve', 'Accounts Credit Approve', 'Approve or reject credit requests within the customer credit limit; cancel gatepasses.', NULL, 31, true),
  ('accounts_credit_senior', 'Accounts Credit Senior', 'Approve credit requests over the customer limit, beyond max days, or with no limit set; edit credit limits and customer types.', NULL, 31, true),
  ('accounts_override', 'Accounts Override', 'Capture more than the billed amount (with a reason).', NULL, 31, true)
ON CONFLICT (name) DO NOTHING;
-- accounts_row_status_internal CROSS JOIN accounts_settings; empty table => no status / broken recalc.
INSERT INTO public.accounts_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
INSERT INTO public.accounts_credit_limits (customer_type, limit_amount, max_days) VALUES
  ('corporate', 200000.00, 30),
  ('individual', NULL, NULL),
  ('insurance', NULL, NULL)
ON CONFLICT (customer_type) DO NOTHING;
SELECT public.accounts_mechanical_recalc(i.reception_entry_id) FROM public.accounts_mechanical_invoices i;
-- v2 summary on-credit tile reads accounts_credit_requests; mirror seed keep_on_credit rows once.
INSERT INTO public.accounts_credit_requests (
  reception_entry_id, mechanical_invoice_id, amount, reason_code, note, expected_date, status,
  requested_by_name, requested_at, decided_by_name, decided_at, is_legacy
)
SELECT inv.reception_entry_id, inv.id,
       GREATEST(COALESCE(inv.billed_amount, 0) - COALESCE(inv.amount_received, 0), 0.01),
       'other', COALESCE(inv.keep_on_credit_reason, 'seed keep on credit'), (current_date + 30),
       'approved', 'seed', COALESCE(inv.keep_on_credit_approved_at, now()),
       inv.keep_on_credit_approved_by, COALESCE(inv.keep_on_credit_approved_at, now()), true
  FROM public.accounts_mechanical_invoices inv
 WHERE inv.keep_on_credit
   AND NOT EXISTS (
     SELECT 1 FROM public.accounts_credit_requests r
      WHERE r.reception_entry_id = inv.reception_entry_id AND r.status IN ('requested', 'approved')
   );
SQL

run_test() {
  local file="$1"
  local out_file
  out_file="$(mktemp)"
  echo "== test: $file =="
  if ! "${PSQL[@]}" -d accounts_desk_test -f "$file" >"$out_file" 2>&1; then
    tail -40 "$out_file" >&2
    rm -f "$out_file"
    exit 1
  fi
  if grep -qE '# Looks like you failed [1-9]' "$out_file"; then
    tail -40 "$out_file" >&2
    rm -f "$out_file"
    exit 1
  fi
  grep -E '# Tests:|# Failed:|All tests successful' "$out_file" | tail -2 || true
  rm -f "$out_file"
}

echo "== apply DBL-0246 (ACCOUNTS-005 BUSY payment export) =="
"${PSQL[@]}" -d accounts_desk_test -f "$ROOT/supabase/migrations/20261231120000_accounts_busy_payment_export_DBL_0246.sql"
echo "== sql_checks DBL-0246 =="
"${PSQL[@]}" -d accounts_desk_test -f "$ROOT/supabase/sql_checks/20261231120000_accounts_busy_payment_export_DBL_0246_checks.sql"

run_test supabase/tests/accounts_desk/10_perf_rpcs.test.sql
# 20_rls_visibility re-applies 20261213110000 and checks policy fingerprints; skip when schema
# already matches production (full_metadata.sql post-cleanup). Run manually on pre-cleanup DBs.
run_test supabase/tests/accounts_desk/30_process_rpcs.test.sql
run_test supabase/tests/accounts_desk/40_cleanup_report.test.sql
run_test supabase/tests/accounts_desk/50_busy_payment_export.test.sql

echo "== apply DBL-0247 (BUSY ledger workflow) =="
"${PSQL[@]}" -d accounts_desk_test -f "$ROOT/supabase/migrations/20261221180000_accounts_busy_payment_ledger_workflow_DBL_0247.sql"
echo "== apply DBL-0250 (pending export re-download) =="
"${PSQL[@]}" -d accounts_desk_test -f "$ROOT/supabase/migrations/20261221193000_accounts_busy_payment_pending_redownload_DBL_0250.sql"
echo "== sql_checks DBL-0250 =="
"${PSQL[@]}" -d accounts_desk_test -f "$ROOT/supabase/sql_checks/20261221193000_accounts_busy_payment_pending_redownload_DBL_0250_checks.sql"

run_test supabase/tests/accounts_desk/51_busy_payment_ledger_workflow.test.sql
run_test supabase/tests/accounts_desk/52_busy_payment_pending_redownload.test.sql

echo "== all accounts_desk regression files finished OK =="