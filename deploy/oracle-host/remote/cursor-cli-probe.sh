#!/bin/bash
set -euo pipefail
docker exec techwheels-service-ai-os-agent-host-1 cursor-agent --help 2>&1 | head -80 || true
echo "---"
docker exec techwheels-service-ai-os-agent-host-1 cursor-agent -p --output-format json --trust "Reply with exactly OK" 2>&1 | tail -20
echo "---model composer-2.5---"
docker exec techwheels-service-ai-os-agent-host-1 cursor-agent -p --output-format json --trust --model composer-2.5 "Reply with exactly OK" 2>&1 | tail -25