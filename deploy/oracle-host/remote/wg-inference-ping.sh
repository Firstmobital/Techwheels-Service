#!/bin/bash
set -e
echo "== wg peer (local-ai-server-01) =="
sudo tw-wg-peer list 2>/dev/null | grep -A1 'local-ai-server-01' || sudo tw-wg-peer list
echo "== ping 10.77.0.2 =="
ping -c 2 -W 2 10.77.0.2 || true
echo "== curl ollama via tunnel (2s) =="
curl -sS -m 2 http://10.77.0.2:11434/api/version || echo "ollama_direct_failed"
