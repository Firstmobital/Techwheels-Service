set -e
. /etc/techwheels/host.conf
: "${SHA:?SHA is required}"
T=$(mktemp -d)
tw-oci os object get --endpoint "https://objectstorage.$REGION.oraclecloud.com" -ns "$NAMESPACE" -bn "$BUCKET" --name ops/service-src-$SHA.tgz --file $T/src.tgz >/dev/null
mkdir $T/src && tar -xzf $T/src.tgz -C $T/src
# Everything of the service CRM lives in /opt/techwheels-service; /opt/techwheels is the sales CRM's.
mkdir -p /opt/techwheels-service; rm -rf /opt/techwheels-service/src.old
[ ! -e /opt/techwheels-service/src ] || mv /opt/techwheels-service/src /opt/techwheels-service/src.old
mv $T/src /opt/techwheels-service/src
[ ! -e /opt/techwheels-service/src.old ] || (cd /opt/techwheels-service/src.old && find deploy agent-server -maxdepth 3 -type f \( -name '*.env' -o -name '.env*' \) | while read f; do [ -e "/opt/techwheels-service/src/$f" ] || { install -D -m 600 "$f" "/opt/techwheels-service/src/$f"; echo "restored $f"; }; done)
E=/opt/techwheels-service/src/deploy/agent-host/agent-host.env
[ -e $E ] || { [ -e /etc/techwheels/service-agent-host.env.bak ] && install -m 600 /etc/techwheels/service-agent-host.env.bak $E && echo "env restored from bak"; }
[ -e $E ] || { echo "first deploy: put the env file at /etc/techwheels/service-agent-host.env.bak first (see RUNBOOK.md)"; exit 2; }
if ! grep -qE '^BROWSER_HOST_TOKEN=[0-9a-f]{64}$' $E; then sed -i '/^BROWSER_HOST_TOKEN=/d' $E; echo "BROWSER_HOST_TOKEN=$(openssl rand -hex 32)" >> $E; echo "browser token generated"; fi
chmod 600 $E
# keep a copy of the env outside the source tree so redeploys always find it
install -m 600 $E /etc/techwheels/service-agent-host.env.bak
cd /opt/techwheels-service/src
docker build -q -f agent-server/Dockerfile -t techwheels-service-ai-os-agent:local . >/dev/null && echo "server image built"
docker build -q -f agent-server/Dockerfile.agent-host -t techwheels-service-ai-os-agent-host:local . >/dev/null && echo "host image built"
docker build -q -f browser-host/Dockerfile -t techwheels-service-ai-os-browser-host:local . >/dev/null && echo "browser image built"
echo "== native arm64 smoke"; docker run --rm --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --entrypoint sh techwheels-service-ai-os-browser-host:local -c "uname -m && cd /app && node src/smoke.js" 2>&1 | grep -vE "dbus|^\s*$" | tail -4
# Never replace the servers under a working AI employee: that cuts its DMS session and the next sign-in gets a Session Warning.
C="docker compose --project-directory /opt/techwheels-service/src/deploy/agent-host -f /opt/techwheels-service/src/deploy/agent-host/docker-compose.yml --env-file $E"
running() { [ -n "$(docker ps -q -f name=^techwheels-service-ai-os-agent-host-1$)" ] || { echo 0; return; }; docker exec techwheels-service-ai-os-agent-host-1 node -e 'fetch(process.env.SUPABASE_URL+"/rest/v1/ai_os_tasks?select=id&status=eq.running",{headers:{apikey:process.env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+process.env.SUPABASE_SERVICE_ROLE_KEY}}).then(r=>r.json()).then(j=>console.log(j.length))' 2>/dev/null || echo unknown; }
for i in $(seq 1 60); do N=$(running); [ "$N" = 0 ] && break; [ $((i % 6)) = 1 ] && echo "waiting for $N running AI task(s)"; sleep 10; done
[ "$N" = 0 ] || { echo "NOT DEPLOYED: $N AI task(s) still running (or not known) after 10 minutes. Try again later."; exit 3; }
# The agent servers stop first (they finish and sign out), then the browser server.
$C stop agent-host agent-server 2>&1 | tail -2
docker compose --project-directory /opt/techwheels-service/src/deploy/agent-host -f /opt/techwheels-service/src/deploy/agent-host/docker-compose.yml --env-file $E up -d 2>&1 | tail -3
sleep 25
docker ps --format '{{.Names}} {{.Status}}' | grep techwheels-service
docker logs --since 1m techwheels-service-ai-os-browser-host-1 2>&1 | tail -3
docker logs --since 1m techwheels-service-ai-os-agent-host-1 2>&1 | tail -6
echo "== agent-host -> browser-host"
docker exec techwheels-service-ai-os-agent-host-1 node -e 'fetch("http://browser-host:7400/health").then(r=>r.json()).then(j=>console.log("health",JSON.stringify(j))).catch(e=>console.log("ERR",e.message))'
docker exec techwheels-service-ai-os-agent-host-1 sh -c 'test -n "$BROWSER_HOST_TOKEN" && echo token-present; echo url=$AI_OS_BROWSER_URL'
docker inspect techwheels-service-ai-os-browser-host-1 --format 'ports={{json .NetworkSettings.Ports}} ro={{.HostConfig.ReadonlyRootfs}} mem={{.HostConfig.Memory}} pids={{.HostConfig.PidsLimit}} caps={{.HostConfig.CapDrop}}'
docker exec techwheels-service-ai-os-browser-host-1 sh -c 'env | grep -c SUPABASE || true'
rm -rf $T
tw-oci os object delete --endpoint "https://objectstorage.$REGION.oraclecloud.com" -ns "$NAMESPACE" -bn "$BUCKET" --name ops/service-src-$SHA.tgz --force >/dev/null 2>&1 || true
