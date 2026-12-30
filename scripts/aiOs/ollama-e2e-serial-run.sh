#!/usr/bin/env bash
# Run read-only Ollama E2E tasks one at a time (avoids browser/GPU contention).
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; source .env.local; set +a
export PGPASSWORD="${SUPABASE_DB_PASSWORD:?}"
PSQL=(psql -h "${SUPABASE_DB_HOST}" -p "${SUPABASE_DB_PORT}" -U "${SUPABASE_DB_USER}" -d "${SUPABASE_DB_NAME}" -X -v ON_ERROR_STOP=1)

poll() {
  local id="$1" t=0 max="${2:-3600}"
  while [ "$t" -lt "$max" ]; do
    st=$("${PSQL[@]}" -t -A -c "SELECT status FROM ai_os_tasks WHERE id='$id'")
    case "$st" in running|queued|awaiting_approval|waiting) sleep 20; t=$((t+20));;
      *) echo "$st"; return 0;; esac
  done
  echo timeout; return 1
}

run_one() {
  local title="$1" sql="$2"
  echo "=== Queue: $title ==="
  id=$("${PSQL[@]}" -qt -A -c "$sql" | head -1 | tr -d '[:space:]')
  echo "task_id=$id"
  poll "$id" 3600 || true
  "${PSQL[@]}" -c "SELECT title, status, left(coalesce(error,output),500) FROM ai_os_tasks WHERE id='$id';"
  "${PSQL[@]}" -c "SELECT sum(duration_ms) dur, sum(load_ms) load, sum(input_tokens) in_t, sum(output_tokens) out_t, round(avg(tokens_per_second)::numeric,1) tps
    FROM ai_os_usage WHERE task_id='$id';"
}

run_one 'E2E EV JC' "INSERT INTO ai_os_tasks (title, instruction, agent_id, priority, input) VALUES (
  'E2E EV JC search screen Dec30',
  'AUDIT ONLY — never click New, Submit, Update, or Estimate. ' || (SELECT instruction FROM ai_os_tasks WHERE agent_id = 'e7a0c0de-0310-4000-a000-000000000001' AND title = 'EV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
  'c10c0000-0000-4000-8000-000000000001', 9, '{\"read_only\":\"true\",\"watch\":{}}'::jsonb) RETURNING id;"

run_one 'E2E PV JC' "INSERT INTO ai_os_tasks (title, instruction, agent_id, priority, input) VALUES (
  'E2E PV JC search screen Dec30',
  'AUDIT ONLY — never click New, Submit, Update, or Estimate. ' || (SELECT instruction FROM ai_os_tasks WHERE agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND title = 'PV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
  'c10c0000-0000-4000-8000-000000000002', 9, '{\"read_only\":\"true\",\"watch\":{}}'::jsonb) RETURNING id;"

run_one 'E2E EV Estimate' "INSERT INTO ai_os_tasks (title, instruction, agent_id, priority, input) VALUES (
  'E2E EV Estimate tools Dec30',
  'READ ONLY benchmark repair_card_id 1992. Step 1: read_estimate_car. Step 2: see_estimate_pictures with exactly one photo id from the list. Step 3: find_ev_parts for one visible damaged panel. Do NOT call save_estimate_draft or any save. If a tool fails, quote the error.',
  'c10c0000-0000-4000-8000-000000000003', 9, '{\"read_only\":\"true\",\"watch\":{},\"repair_card_id\":1992,\"bodyshop_estimate_id\":1}'::jsonb) RETURNING id;"

run_one 'E2E PV Estimate' "INSERT INTO ai_os_tasks (title, instruction, agent_id, priority, input) VALUES (
  'E2E PV Estimate tools Dec30',
  'READ ONLY benchmark repair_card_id 1992 (bodyshop_estimate_id 1). Step 1: read_estimate_car (required). Step 2: see_estimate_pictures for one photo only. Step 3: pv_parts_used with a part name you see. No save_estimate_draft or saves. Quote tool outputs for registration and at least one part lookup.',
  'c10c0000-0000-4000-8000-000000000004', 9, '{\"read_only\":\"true\",\"watch\":{},\"repair_card_id\":1992,\"bodyshop_estimate_id\":1}'::jsonb) RETURNING id;"