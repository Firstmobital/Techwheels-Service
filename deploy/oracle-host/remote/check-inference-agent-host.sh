#!/bin/bash
set -e
docker inspect techwheels-service-ai-os-agent-host-1 --format 'networks={{json .NetworkSettings.Networks}}'
docker exec techwheels-service-ai-os-agent-host-1 sh -c 'test -n "$AI_OS_INFERENCE_GATEWAY_URL" && echo gateway_url_set || echo gateway_url_missing'
docker exec techwheels-service-ai-os-agent-host-1 node -e '
const u=process.env.AI_OS_INFERENCE_GATEWAY_URL,t=process.env.AI_OS_INFERENCE_GATEWAY_TOKEN;
if(!u||!t){console.log("skip gateway ping");process.exit(0)}
fetch(u.replace(/\/$/,"")+"/api/tags",{headers:{Authorization:"Bearer "+t}}).then(async r=>{
  console.log("gateway_tags_status",r.status); console.log((await r.text()).slice(0,200));
}).catch(e=>console.log("gateway_err",e.message));
'