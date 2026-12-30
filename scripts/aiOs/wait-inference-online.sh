#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MAX="${1:-1800}"
t=0
while [ "$t" -lt "$MAX" ]; do
  out=$(echo 'sudo tw-wg-peer list' | "$ROOT/deploy/oracle-host/rc.sh" 60 2>&1 | tail -3 || true)
  if echo "$out" | grep -qE 'last handshake [0-9]+s ago' && ! echo "$out" | grep -qE 'last handshake [0-9]{5,}s ago'; then
    tags=$("$ROOT/deploy/oracle-host/run-script.sh" 90 "$ROOT/deploy/oracle-host/remote/ollama-gateway-tags.sh" 2>&1 | tail -1 || true)
    if echo "$tags" | grep -q 'qwen3-vl:4b-instruct'; then echo "inference_online"; exit 0; fi
  fi
  sleep 60; t=$((t+60))
done
exit 1
