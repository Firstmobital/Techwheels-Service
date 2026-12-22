// A small fake Switch server for tests: the agent WebSocket (node:http
// upgrade) and the REST routes the bridge uses. Behaviour is scripted per
// test; every request is recorded.
import crypto from "node:crypto";
import http from "node:http";
import { wrapSocket } from "../src/switch/client.js";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export async function startFakeSwitch({ speaks = 9, accepts = 8, upgradeStatus = null, onSocket = null, ops = {} } = {}) {
  const fake = {
    upgrades: [], sockets: [], requests: [], ops,
    upgradeStatus, onSocket, generation: 0,
    connectionState(extra = {}) {
      fake.generation += 1;
      return { event: "connection_state", data: { connection_id: "c", agent_id: "sw-agent-1", generation: fake.generation, scope: "all", filter: "addressed",
        rooms: [], cursor: 0, position: {}, protocol: speaks, heartbeat_interval_seconds: 10,
        server: { version: "0.33.3-fake", contracts: { "agent-protocol": { speaks, accepts } } }, ...extra } };
    },
  };
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const entry = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
    fake.requests.push(entry);
    const m = req.url.match(/^\/agents\/[^/]+\/ops\/([^/?]+)/);
    let status = 200;
    let out = { ok: true };
    if (m) {
      const handler = fake.ops[m[1]];
      const r = handler ? await handler(entry) : { status: 200, body: { result: { event_id: `$evt-${fake.requests.length}` } } };
      status = r.status ?? 200;
      out = r.body;
    } else if (/\/connection\/placements$/.test(req.url)) {
      out = { placements: entry.body.placements, refused: {} };
    } else if (/\/events\/report$/.test(req.url)) status = 202;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(out));
  });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://x");
    fake.upgrades.push({ url, headers: req.headers });
    if (fake.upgradeStatus) {
      socket.end(`HTTP/1.1 ${fake.upgradeStatus} Nope\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n{"detail":"bad key"}`);
      return;
    }
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + GUID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const ws = wrapSocket(socket, head, { mask: false });
    ws.received = [];
    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));
    ws.on("message", (t) => ws.received.push(JSON.parse(t)));
    fake.sockets.push(ws);
    if (fake.onSocket) fake.onSocket(ws, fake.sockets.length - 1, url);
    else ws.sendJson(fake.connectionState());
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = async () => {
    for (const ws of fake.sockets) ws.terminate();
    await new Promise((r) => server.close(r));
  };
  fake.opCalls = (name) => fake.requests.filter((r) => r.url.includes(`/ops/${name}`));
  return fake;
}

export async function until(fn, { timeout = 3000, step = 10 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, step));
  }
}
