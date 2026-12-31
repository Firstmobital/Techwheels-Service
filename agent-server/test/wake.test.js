import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createMemoryStore, makeAgent, scriptedAdapter } from "./memoryStore.js";
import { createServer } from "../src/index.js";
import { loadConfig } from "../src/config.js";
import { createWakeChannel } from "../src/wake.js";

// Runs a server on a fake clock and counts its store calls (each is at least one request).
async function harness(t, { wake = true, ready = true, agents = [makeAgent()], adapter = scriptedAdapter([]), agentHost = false } = {}) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: Date.parse("2026-12-25T04:00:00Z") });
  t.mock.method(console, "log", () => {});
  const inner = createMemoryStore({ agents });
  const calls = {};
  const store = new Proxy(inner, { get(o, k) {
    const v = o[k];
    return typeof v !== "function" ? v : (...a) => { calls[k] = (calls[k] || 0) + 1; return v.apply(o, a); };
  } });
  const ch = { ready, pings: 0, async start() {}, async stop() {}, ping() { this.pings++; } };
  const cfg = loadConfig({ SUPABASE_URL: "http://x", SUPABASE_SERVICE_ROLE_KEY: "k", AI_OS_RUNNER_ID: "r1", ...(wake ? {} : { AI_OS_WAKE: "0" }) });
  const server = createServer(cfg, store, { adapters: { claude: adapter }, wakeChannel: (o) => Object.assign(ch, { signal: o.onWake, reconnected: o.onReady }) });
  await server.start();
  const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  const advance = async (secs) => { for (let i = 0; i < secs; i++) { t.mock.timers.tick(1000); await flush(); } };
  const total = () => Object.values(calls).reduce((a, b) => a + b, 0);
  const reset = () => { for (const k of Object.keys(calls)) delete calls[k]; };
  t.after(() => server.stop());
  await flush();
  return { inner, calls, ch, server, advance, flush, total, reset };
}

test("idle: an hour asleep costs a fraction of constant polling", async (t) => {
  const h = await harness(t);
  await h.advance(120); // start-up minute, then asleep
  h.reset();
  await h.advance(3600);
  const asleep = h.total();
  assert.ok(h.calls.claimTasks <= 13, `task checks: ${h.calls.claimTasks}`);
  assert.ok(h.calls.heartbeat >= 60, "still reports it is alive often enough to show online");
  assert.ok(h.ch.pings >= 11, "signal path checked at every sweep");
  assert.ok(asleep < 260, `calls in an idle hour: ${asleep}`);
  t.diagnostic(`idle hour with wake: ${asleep} calls ${JSON.stringify(h.calls)}`);
});

test("AI_OS_WAKE=0 keeps the old constant polling", async (t) => {
  const h = await harness(t, { wake: false });
  h.reset();
  await h.advance(3600);
  assert.equal(h.calls.claimTasks, 1200);
  t.diagnostic(`idle hour polling: ${h.total()} calls`);
});

test("a signal starts a task at once, and the server goes back to sleep after it", async (t) => {
  const agent = makeAgent();
  const h = await harness(t, { agents: [agent], adapter: scriptedAdapter([{ text: "done" }]) });
  await h.advance(120);
  const task = await h.inner.insertTask({ title: "A", instruction: "a", agent_id: agent.id });
  await h.advance(20);
  assert.equal((await h.inner.getTask(task.id)).status, "queued", "asleep: nothing polled");
  h.ch.signal("ai_os_tasks");
  await h.advance(1);
  assert.equal((await h.inner.getTask(task.id)).status, "completed");
  await h.advance(90);
  h.reset();
  await h.advance(120);
  assert.ok(h.total() < 25, `asleep again: ${h.total()}`);
});

test("a lost signal only delays the task until the next sweep", async (t) => {
  const agent = makeAgent();
  const h = await harness(t, { agents: [agent], adapter: scriptedAdapter([{ text: "done" }]) });
  await h.advance(120);
  const task = await h.inner.insertTask({ title: "A", instruction: "a", agent_id: agent.id });
  await h.advance(301);
  assert.equal((await h.inner.getTask(task.id)).status, "completed");
});

test("without working signals it checks every 15 seconds, and once on reconnect", async (t) => {
  const agent = makeAgent();
  const h = await harness(t, { ready: false, agents: [agent], adapter: scriptedAdapter([{ text: "one" }, { text: "two" }]) });
  await h.advance(120);
  const a = await h.inner.insertTask({ title: "A", instruction: "a", agent_id: agent.id });
  await h.advance(17);
  assert.equal((await h.inner.getTask(a.id)).status, "completed");
  h.ch.ready = true;
  await h.advance(120);
  const b = await h.inner.insertTask({ title: "B", instruction: "b", agent_id: agent.id });
  h.ch.reconnected();
  await h.advance(1);
  assert.equal((await h.inner.getTask(b.id)).status, "completed");
});

test("a task waiting for its time runs on time while asleep", async (t) => {
  const agent = makeAgent();
  const h = await harness(t, { agents: [agent], adapter: scriptedAdapter([{ text: "later" }]) });
  const task = await h.inner.insertTask({ title: "L", instruction: "l", agent_id: agent.id, not_before: new Date(Date.now() + 200_000).toISOString() });
  await h.advance(195);
  assert.equal((await h.inner.getTask(task.id)).status, "queued");
  await h.advance(8);
  assert.equal((await h.inner.getTask(task.id)).status, "completed");
});

test("a task that comes due just as the server falls asleep is not left for the sweep", async (t) => {
  for (let ms = 57_000; ms <= 63_000; ms += 500) {
    await t.test(`due after ${ms} ms`, async (t2) => {
      const agent = makeAgent();
      const h = await harness(t2, { agents: [agent], adapter: scriptedAdapter([{ text: "retried" }]) });
      const task = await h.inner.insertTask({ title: "W", instruction: "w", agent_id: agent.id, not_before: new Date(Date.now() + ms).toISOString() });
      await h.advance(70);
      assert.equal((await h.inner.getTask(task.id)).status, "completed");
    });
  }
});

const slowAdapter = () => {
  const ends = [];
  return { ends, name: "slow", complete: () => new Promise((r) => { ends.push(() => r({ text: "ok", toolCalls: [], stop: "end", usage: {} })); }) };
};

test("while a task runs, new work is not polled for", async (t) => {
  const agent = makeAgent();
  const adapter = slowAdapter();
  const h = await harness(t, { agents: [agent], adapter });
  await h.inner.insertTask({ title: "S", instruction: "s", agent_id: agent.id });
  h.ch.signal("ai_os_tasks");
  await h.advance(200);
  h.reset();
  await h.advance(600);
  t.diagnostic(`10 minutes working: ${h.total()} calls ${JSON.stringify(h.calls)}`);
  assert.ok(h.calls.claimTasks <= 41, `task checks: ${h.calls.claimTasks}`);
  assert.ok(h.calls.claimEvents <= 11, `event checks: ${h.calls.claimEvents}`);
  assert.ok(h.total() < 300, `calls: ${h.total()}`);
  assert.ok(h.ch.pings >= 2, "the signal path is still checked");
  adapter.ends[0]();
  await h.flush();
});

test("while a task runs, a signal starts the next one at once", async (t) => {
  const [a, b] = [makeAgent(), makeAgent({ id: "00000000-0000-4000-8000-0000000000b2", name: "B" })];
  const adapter = slowAdapter();
  const h = await harness(t, { agents: [a, b], adapter });
  await h.inner.insertTask({ title: "1", instruction: "1", agent_id: a.id });
  h.ch.signal("ai_os_tasks");
  await h.advance(121);
  const second = await h.inner.insertTask({ title: "2", instruction: "2", agent_id: b.id });
  h.ch.signal("ai_os_tasks");
  await h.flush();
  assert.equal((await h.inner.getTask(second.id)).status, "running");
  adapter.ends.forEach((end) => end());
  await h.flush();
});

test("while a task runs without working signals, it still checks only every 15 seconds", async (t) => {
  const agent = makeAgent();
  const adapter = slowAdapter();
  const h = await harness(t, { ready: false, agents: [agent], adapter });
  await h.inner.insertTask({ title: "S", instruction: "s", agent_id: agent.id });
  await h.advance(60);
  h.reset();
  await h.advance(300);
  assert.ok(h.calls.claimTasks >= 19 && h.calls.claimTasks <= 21, `task checks: ${h.calls.claimTasks}`);
  assert.ok(h.calls.claimEvents <= 21, `event checks: ${h.calls.claimEvents}`);
  adapter.ends[0]();
  await h.flush();
});

test("a signal for a planned task wakes the server on time, without staying awake", async (t) => {
  const agent = makeAgent();
  const h = await harness(t, { agents: [agent], adapter: scriptedAdapter([{ text: "later" }]) });
  await h.advance(120);
  const task = await h.inner.insertTask({ title: "P", instruction: "p", agent_id: agent.id, not_before: new Date(Date.now() + 100_000).toISOString() });
  h.reset();
  h.ch.signal("ai_os_tasks");
  await h.advance(95);
  assert.equal(h.calls.claimTasks, 1, "one look, then asleep");
  assert.equal(h.calls.claimEvents, undefined, "other checks are not run");
  await h.advance(8);
  assert.equal((await h.inner.getTask(task.id)).status, "completed");
});

test("a check that failed on a signal is tried again soon", async (t) => {
  const agent = makeAgent();
  const h = await harness(t, { agents: [agent], adapter: scriptedAdapter([{ text: "done" }]) });
  t.mock.method(console, "error", () => {});
  await h.advance(120);
  const task = await h.inner.insertTask({ title: "F", instruction: "f", agent_id: agent.id });
  const real = h.inner.claimTasks;
  h.inner.claimTasks = async () => { h.inner.claimTasks = real; throw new Error("network"); };
  h.ch.signal("ai_os_tasks");
  await h.advance(20);
  assert.equal((await h.inner.getTask(task.id)).status, "completed");
});

// ── The signal channel, with the real supabase-js client against a small
//    stand-in for Supabase (REST rpc + the Realtime websocket protocol). ──
async function fakeSupabase() {
  const st = { sockets: new Set(), joins: [], deaf: false, topic: null };
  const frame = (s) => { const b = Buffer.from(s); return Buffer.concat([b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]), b]); };
  const send = (sock, joinRef, ref, topic, event, payload) => sock.write(frame(JSON.stringify(sock.v2 ? [joinRef, ref, topic, event, payload] : { topic, event, payload, ref, join_ref: joinRef })));
  st.broadcast = (payload) => { for (const s of st.sockets) if (s.topic) send(s, null, null, s.topic, "broadcast", { type: "broadcast", event: "wake", payload }); };
  st.drop = () => { for (const s of st.sockets) s.destroy(); };
  const server = http.createServer((req, res) => {
    let body = ""; req.on("data", (d) => { body += d; }); req.on("end", () => {
      res.writeHead(204); res.end();
      if (req.url.endsWith("/rpc/ai_os_wake_ping") && !st.deaf) st.broadcast({ reason: "ping", nonce: JSON.parse(body).p_nonce });
    });
  });
  server.on("upgrade", (req, sock) => {
    sock.v2 = /vsn=2/.test(req.url);
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`);
    st.sockets.add(sock); sock.on("close", () => st.sockets.delete(sock)); sock.on("error", () => {});
    let buf = Buffer.alloc(0);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 6) {
        let len = buf[1] & 127, off = 2;
        if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4);
        const data = Buffer.from(buf.subarray(off + 4, off + 4 + len)).map((b, i) => b ^ mask[i % 4]);
        const op = buf[0] & 15; buf = buf.subarray(off + 4 + len);
        if (op !== 1) continue;
        const m = JSON.parse(data.toString());
        const [joinRef, ref, topic, event, payload] = Array.isArray(m) ? m : [m.join_ref, m.ref, m.topic, m.event, m.payload];
        if (event === "phx_join") { sock.topic = topic; st.joins.push({ topic, payload }); }
        send(sock, joinRef, ref, topic, "phx_reply", { status: "ok", response: { postgres_changes: [] } });
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  st.url = `http://127.0.0.1:${server.address().port}`;
  st.close = () => { st.drop(); server.close(); };
  return st;
}
const until = async (fn, what, ms = 8000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 20)); } };

test("the channel is private, trusted only after its ping returns, and recovers from a dropped connection", async (t) => {
  const sb = await fakeSupabase();
  const client = createClient(sb.url, "service-key", { auth: { persistSession: false, autoRefreshToken: false } });
  const woke = []; let readies = 0;
  const ch = createWakeChannel({ client, runnerId: "r1", onWake: (r) => woke.push(r), onReady: () => { readies++; }, log: {}, pingTimeoutMs: 150 });
  t.after(async () => { await ch.stop(); client.realtime.disconnect(); sb.close(); });
  await ch.start();
  await until(() => ch.ready, "first ping");
  assert.equal(sb.joins[0].topic, "realtime:ai-os:wake");
  assert.equal(sb.joins[0].payload.config.private, true);
  assert.equal(sb.joins[0].payload.access_token, "service-key");

  sb.broadcast({ reason: "ai_os_tasks" });
  sb.broadcast({ reason: "ping", nonce: "another runner" });
  await until(() => woke.length, "signal");
  assert.deepEqual(woke, ["ai_os_tasks"]);

  sb.deaf = true; // connected, but signals no longer arrive
  await ch.ping();
  await until(() => !ch.ready, "unanswered ping noticed");
  sb.deaf = false;
  await ch.ping();
  await until(() => ch.ready, "answered again");

  sb.drop();
  await until(() => !ch.ready, "drop noticed");
  await until(() => ch.ready, "rejoined");
  assert.ok(readies >= 3);
});
