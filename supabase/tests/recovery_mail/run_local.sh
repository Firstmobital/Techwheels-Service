#!/usr/bin/env bash
# DBL-0396 on a throwaway LOCAL Postgres database. Never point this at production. Connection: the usual libpq variables.
set -euo pipefail
cd "$(dirname "$0")/../../.."
DB=recovery_mail_test
psql -d postgres -X -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB"
run() { psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -1 -f "$1" >/dev/null; }
run supabase/tests/recovery_mail/00_stub.sql
# the two functions of DBL-0342 used as they are
python3 - <<'PY' | psql -d "$DB" -X -q -v ON_ERROR_STOP=1
import re
def fn(path, name):
    s = open(path).read(); i = s.index(f'CREATE OR REPLACE FUNCTION public.{name}('); return s[i:s.index('$$;', s.index('$$', i) + 2) + 3]
print(fn('supabase/migrations/20261231710000_bodyshop_recovery_insurance_email_DBL_0342.sql', 'bodyshop_recovery_email_unsuitable'))
print(fn('supabase/migrations/20261231720000_bodyshop_recovery_insurance_email_fixes_DBL_0342b.sql', 'bodyshop_recovery_email_finish'))
PY
M=supabase/migrations/20261232210000_bodyshop_recovery_bulk_mail_DBL_0396.sql
run "$M"; run "$M" # safe to re-run
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/recovery_mail/10_recovery_mail.test.sql >/dev/null
echo "ok  recovery mail"
M=supabase/migrations/20261232230000_bodyshop_recovery_reply_utr_amount_DBL_0398.sql
run "$M"; run "$M"
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/recovery_mail/20_reply_utr_amount.test.sql >/dev/null
echo "ok  UTR and amount"
run supabase/tests/recovery_mail/30_stub.sql
M=supabase/migrations/20261232240000_bodyshop_recovery_reply_post_DBL_0399.sql
run "$M"; run "$M"
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/recovery_mail/30_reply_post.test.sql >/dev/null
echo "ok  posting"
run supabase/sql_checks/rollback/bodyshop_recovery_reply_post_rollback_DBL_0399.sql
run supabase/sql_checks/rollback/bodyshop_recovery_reply_utr_amount_rollback_DBL_0398.sql
run supabase/sql_checks/rollback/bodyshop_recovery_bulk_mail_rollback_DBL_0396.sql
psql -d "$DB" -X -At -v ON_ERROR_STOP=1 -c "SELECT 1/(CASE WHEN (SELECT count(*) FROM pg_proc WHERE proname ~ 'recovery_(bulk|reply|replies|worker|mails|insurer|from|can)') = 0 THEN 1 ELSE 0 END)" >/dev/null
echo "ok  rollback"
