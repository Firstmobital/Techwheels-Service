#!/usr/bin/env bash
# Batched BODYSHOP-QUEUE-RULES-v2 backfill — one card per transaction (production-safe).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
set -a
# shellcheck source=/dev/null
source "$ROOT/.env.local" 2>/dev/null || true
set +a
export PGPASSWORD="${SUPABASE_DB_PASSWORD:?missing SUPABASE_DB_PASSWORD}"
PSQL=(psql -h "$SUPABASE_DB_HOST" -p "${SUPABASE_DB_PORT:-5432}" -U "$SUPABASE_DB_USER" -d "$SUPABASE_DB_NAME" -v ON_ERROR_STOP=1 -q)

IDS="$("${PSQL[@]}" -t -A -c "SELECT id FROM public.bodyshop_repair_cards WHERE overall_status = 'active' ORDER BY id")"
TOTAL=$(echo "$IDS" | grep -c . || true)
N=0
ERR=0
for id in $IDS; do
  N=$((N + 1))
  if ! "${PSQL[@]}" -c "SELECT public.recompute_bodyshop_stage_worklist_projection_for_card(${id}, 1, 18, 'batch_v2_backfill');" >/dev/null; then
    echo "FAIL card $id" >&2
    ERR=$((ERR + 1))
  fi
  if (( N % 100 == 0 )); then
    echo "progress $N / $TOTAL"
  fi
done
echo "done $N cards, errors=$ERR"