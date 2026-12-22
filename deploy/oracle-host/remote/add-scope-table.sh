# Adds one table to AI_OS_DATA_SCOPE_TABLES for agent-host and recreates ONLY
# the agent-host container (browser-host and its DMS sign-ins are untouched).
# Usage: run-script.sh 200 remote/add-scope-table.sh TABLE=my_queue_view
# Check first that no AI OS task is running on runner service-agent-host-1.
set -e
: "${TABLE:?TABLE is required}"; [[ $TABLE =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || { echo "bad table name"; exit 2; }
D=/opt/techwheels-service/src/deploy/agent-host; E=$D/agent-host.env; TS=$(date -u +%Y%m%dT%H%M%SZ)
BH=techwheels-service-ai-os-browser-host-1; AH=techwheels-service-ai-os-agent-host-1
echo "browser-host started: $(docker inspect -f '{{.State.StartedAt}}' $BH)"
install -m 600 "$E" "$E.bak-$TS"; echo "backup: $E.bak-$TS"
echo "before: [$(grep '^AI_OS_DATA_SCOPE_TABLES=' "$E" | cut -d= -f2- || true)]"
if grep -q '^AI_OS_DATA_SCOPE_TABLES=' "$E"; then
  grep -qE "^AI_OS_DATA_SCOPE_TABLES=(.*,)?$TABLE(,.*)?$" "$E" || sed -i "s/^\(AI_OS_DATA_SCOPE_TABLES=.*\)$/\1,$TABLE/" "$E"
else echo "AI_OS_DATA_SCOPE_TABLES=$TABLE" >> "$E"; fi
chmod 600 "$E"; install -m 600 "$E" /etc/techwheels/service-agent-host.env.bak   # what redeploys restore from
echo "after:  [$(grep '^AI_OS_DATA_SCOPE_TABLES=' "$E" | cut -d= -f2-)]"
docker compose --project-directory $D -f $D/docker-compose.yml --env-file "$E" up -d --no-deps --force-recreate agent-host 2>&1 | tail -3
sleep 20
docker ps --format '{{.Names}}  {{.Status}}' | grep agent-host
echo "browser-host started: $(docker inspect -f '{{.State.StartedAt}}' $BH)  (must equal the line above)"
echo "container: [$(docker exec $AH printenv AI_OS_DATA_SCOPE_TABLES)]"
echo "'not allowed' warnings since restart: $(docker logs --since 1m $AH 2>&1 | grep -c 'not allowed for data scopes' || true)"
