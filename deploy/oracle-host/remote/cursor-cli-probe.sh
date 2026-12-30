#!/bin/bash
set -euo pipefail
C=techwheels-service-ai-os-agent-host-1
PATHFIX='export PATH=/opt/aicli/bin:$PATH;'
docker exec "$C" bash -lc "${PATHFIX}cursor-agent --help 2>&1" | head -80 || true
echo "--- json wrong order (flags before prompt) ---"
docker exec "$C" bash -lc "${PATHFIX}cursor-agent -p --output-format json --trust 'Reply with exactly OK'" 2>&1 | tail -15
echo "--- json prompt-last like production harness ---"
docker exec "$C" bash -lc "${PATHFIX}cursor-agent -p --output-format json --trust Reply with exactly OK" 2>&1 | tail -15
echo "--- stream-json MCP smoke (no mcp file; expect stderr or empty) ---"
docker exec "$C" bash -lc "${PATHFIX}cursor-agent -p --output-format stream-json --trust --mode agent 'Reply with exactly OK'" 2>&1 | tail -20