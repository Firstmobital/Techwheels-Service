# Read-only health check (run with run-script.sh 200 remote/health.sh).
docker ps --format '{{.Names}}  {{.Status}}' | sort
for c in techwheels-service-ai-os-agent-server-1 techwheels-service-ai-os-agent-host-1; do
  echo "== $c (last 10 min, warnings only)"; docker logs --since 10m "$c" 2>&1 | grep -iE "warn|error|not allowed" | tail -8 | cut -c1-220
done
echo "== agent-host -> browser-host"
docker exec techwheels-service-ai-os-agent-host-1 node -e 'fetch("http://browser-host:7400/health").then(r=>r.json()).then(j=>console.log("health",JSON.stringify(j))).catch(e=>console.log("ERR",e.message))'
echo "== data scope tables: [$(docker exec techwheels-service-ai-os-agent-host-1 printenv AI_OS_DATA_SCOPE_TABLES || true)]"
df -h / | tail -1; uptime
