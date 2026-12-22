#!/usr/bin/env bash
# Applies the AI OS migrations through the Supabase Management API. Run by deploy-ai-os.yml.
# Needs SUPABASE_ACCESS_TOKEN and PROJECT_REF.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash scripts/aiOs/buildMigrationSql.sh | jq -Rs '{query: .}' > "${RUNNER_TEMP:-/tmp}/ai-os.json"
code=$(curl -sS -o "${RUNNER_TEMP:-/tmp}/ai-os.out" -w '%{http_code}' -X POST \
  "https://api.supabase.com/v1/projects/$PROJECT_REF/database/query" \
  -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -H 'Content-Type: application/json' \
  --data-binary @"${RUNNER_TEMP:-/tmp}/ai-os.json")
head -c 2000 "${RUNNER_TEMP:-/tmp}/ai-os.out"; echo
case $code in 200|201) echo "applied";; *) echo "HTTP $code: nothing was applied"; exit 1;; esac
