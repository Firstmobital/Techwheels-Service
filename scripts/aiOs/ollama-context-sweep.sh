#!/usr/bin/env bash
# Sweep qwen3:8b context_tokens on Local AI Server 01 and re-run JC read-only benchmarks.
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; source .env.local 2>/dev/null || true; set +a
export PGPASSWORD="${SUPABASE_DB_PASSWORD:?}"
PSQL=(psql -h "${SUPABASE_DB_HOST}" -p "${SUPABASE_DB_PORT}" -U "${SUPABASE_DB_USER}" -d "${SUPABASE_DB_NAME}" -X -v ON_ERROR_STOP=1)
SRV='a10c0000-0000-4000-8000-0000000000f1'
EV='c10c0000-0000-4000-8000-000000000001'
PV='c10c0000-0000-4000-8000-000000000002'
poll() {
  local id="$1" t=0
  while [ "$t" -lt 900 ]; do
    st=$("${PSQL[@]}" -t -A -c "SELECT status FROM ai_os_tasks WHERE id='$id'")
    case "$st" in running|queued|awaiting_approval|waiting) sleep 15; t=$((t+15));; *) echo "$st"; return 0;; esac
  done
  echo timeout; return 1
}
run_pair() {
  local ctx="$1"
  echo "=== context_tokens=$ctx ==="
  "${PSQL[@]}" -c "UPDATE ai_os_provider_accounts SET context_tokens = $ctx WHERE id = '$SRV';"
  "${PSQL[@]}" <<EOF
INSERT INTO ai_os_tasks (title, instruction, agent_id, priority, input) VALUES
('Bench EV ctx $ctx',
 (SELECT instruction FROM ai_os_tasks WHERE agent_id = 'e7a0c0de-0310-4000-a000-000000000001' AND title = 'EV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 '$EV', 9, '{"read_only":"true","watch":{},"bench":"ev-'$ctx'"}'::jsonb),
('Bench PV ctx $ctx',
 (SELECT instruction FROM ai_os_tasks WHERE agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND title = 'PV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 '$PV', 9, '{"read_only":"true","watch":{},"bench":"pv-'$ctx'"}'::jsonb)
RETURNING id, title;
EOF
  mapfile -t ids < <("${PSQL[@]}" -t -A -c "SELECT id FROM ai_os_tasks WHERE title IN ('Bench EV ctx $ctx','Bench PV ctx $ctx') ORDER BY title"))
  for id in "${ids[@]}"; do poll "$id" || true; done
  "${PSQL[@]}" -c "
SELECT t.title, t.status, left(coalesce(t.output,t.error),100) AS summary,
 (SELECT sum(duration_ms) FROM ai_os_usage u WHERE u.task_id=t.id) AS ms,
 (SELECT sum(load_ms) FROM ai_os_usage u WHERE u.task_id=t.id) AS load_ms,
 (SELECT round(avg(tokens_per_second)::numeric,1) FROM ai_os_usage u WHERE u.task_id=t.id) AS tps
FROM ai_os_tasks t WHERE t.title LIKE 'Bench % ctx $ctx';"
}
for ctx in 8192 16384 32768; do run_pair "$ctx"; done
"${PSQL[@]}" -c "UPDATE ai_os_provider_accounts SET context_tokens = 32768 WHERE id = '$SRV';"