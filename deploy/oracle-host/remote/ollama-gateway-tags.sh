#!/bin/bash
# List models on Local AI Server 01 through the private gateway (from agent-host).
set -e
docker exec techwheels-service-ai-os-agent-host-1 node -e '
const http = require("http");
const url = new URL(process.env.AI_OS_INFERENCE_GATEWAY_URL);
const token = process.env.AI_OS_INFERENCE_GATEWAY_TOKEN;
const endpoint = process.env.OLLAMA_ENDPOINT || "http://10.77.0.2:11434";
const path = "/api/tags";
const req = http.request({ host: url.hostname, port: url.port || 80, method: "GET", path, headers: {
  authorization: "Bearer " + token,
  "x-tw-endpoint": endpoint,
  "x-tw-limit": "1",
  "x-tw-timeout-ms": "60000",
}}, (res) => {
  const chunks = [];
  res.on("data", (c) => chunks.push(c));
  res.on("end", () => console.log(Buffer.concat(chunks).toString()));
});
req.on("error", (e) => { console.error(e.message); process.exit(1); });
req.end();
'