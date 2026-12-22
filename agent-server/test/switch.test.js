import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { SwitchClient, mergePosition, protocolCompatible, backoffDelay, FrameReader, encodeFrame, OP } from "../src/switch/client.js";
import { createSwitchBridge, externalRef, sessionIdForRoom } from "../src/switch/bridge.js";
import { startSwitchBridges } from "../src/switch/index.js";
import { sendChannelMessage, registerChannelSender } from "../src/tools/channels.js";
import { channelReplier, initialPrompt, runTask } from "../src/harness.js";
import { createMemoryStore, makeAgent, scriptedAdapter } from "./memoryStore.js";
import { startFakeSwitch, until } from "./switchFake.js";

const ROOM = "!room1:localhost";
const fastClient = (extra = {}) => (opts) => new SwitchClient({ ...opts, backoff: () => 40, restartDelay: () => 15, ...extra });

function setup(fake, { agentOverrides = {}, config = {} } = {}) {
  const agent = makeAgent({ approval_required: [], ...agentOverrides });
  const connector = {
    id: crypto.randomUUID(), key: "switch_sales", name: "Switch", kind: "switch", enabled: true,
    endpoint_url: fake.url, secret_env: "AI_OS_SECRET_SWITCH_KEY",
    config: { agent_id: "sw-agent-1", crm_agent_id: agent.id, room_ids: [ROOM], mode: "A", ...config },
  };
  const store = createMemoryStore({ agents: [agent], connectors: [connector] });
  const env = {
    AI_OS_SECRET_SWITCH_KEY: "agent-key-123", AI_OS_SWITCH_ALLOW_HTTP_LOCAL: "1",
    AI_OS_SECRET_HOSTS: JSON.stringify({ AI_OS_SECRET_SWITCH_KEY: ["127.0.0.1"] }),
  };
  return { agent, connector, store, env };
}

function messageFrame({ id = "$m1", body = "What is the on-road price of the Nexon?", seq = 5, thread = null, room = ROOM } = {}) {
  return { event: "message", id: seq, data: { type: "message", room_id: room, sequence: seq, position: { [`r:${room}`]: seq },
    payload: { addressed: true, sender: "@asha:localhost", sender_name: "Asha", sender_kind: "user", message_id: id, body, timestamp: Date.now(), thread_id: thread, attachments: [] } } };
}

test("switch client: pure helpers (positions, protocol range, backoff, framing)", () => {
  assert.deepEqual(mergePosition({ s: 4, "r:a": 9 }, { s: 3, "r:a": 10, "r:b": 1 }), { s: 4, "r:a": 10, "r:b": 1 });
  assert.equal(protocolCompatible({ server: { contracts: { "agent-protocol": { speaks: 9, accepts: 8 } } } }).ok, true);
  assert.equal(protocolCompatible({ server: { contracts: { "agent-protocol": { speaks: 11, accepts: 10 } } } }).ok, false);
  assert.equal(protocolCompatible({ protocol: 8 }).ok, false);
  for (let n = 1; n < 12; n++) { const d = backoffDelay(n); assert.ok(d >= 1000 && d <= 30000, String(d)); }
  const r = new FrameReader();
  const big = "x".repeat(70000);
  const frames = r.push(Buffer.concat([encodeFrame(OP.TEXT, "hi", { mask: true }), encodeFrame(OP.TEXT, big, { mask: false })]));
  assert.deepEqual(frames.map((f) => f.payload.toString()), ["hi", big]);
});

test("switch client: handshake sends Bearer + protocol query params and persists the connection state", async () => {
  const fake = await startFakeSwitch();
  const persisted = [];
  const client = new SwitchClient({ baseUrl: fake.url, agentId: "sw-agent-1", apiKey: "k-1", connectionId: "conn-stable-1", clientVersion: "1.2.3", persist: async (p) => persisted.push(p) });
  client.start();
  await until(() => client.state === "connected");
  const up = fake.upgrades[0];
  assert.equal(up.headers.authorization, "Bearer k-1");
  assert.equal(up.url.pathname, "/agents/sw-agent-1/connection/ws");
  const q = Object.fromEntries(up.url.searchParams);
  assert.deepEqual({ ...q }, { connection_id: "conn-stable-1", scope: "all", filter: "addressed", start_at: "head", protocol: "9", protocol_accepts: "8", client: "techwheels-agent-server", client_version: "1.2.3" });
  await until(() => persisted.some((p) => p.generation === 1 && p.server_version === "0.33.3-fake"));
  await client.stop();
  await fake.close();
});

test("switch client: refuses a server whose protocol range does not include revision 9", async () => {
  const fake = await startFakeSwitch({ speaks: 7, accepts: 6 });
  const client = new SwitchClient({ baseUrl: fake.url, agentId: "a", apiKey: "k", backoff: () => 20 });
  client.start();
  await until(() => client.state === "terminal");
  assert.match(client.terminalReason, /protocol mismatch.*6\.\.7/);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(fake.upgrades.length, 1, "no reconnect after a protocol refusal");
  await fake.close();
});

test("switch client: answers ping with pong carrying the handled position", async () => {
  const fake = await startFakeSwitch();
  const client = new SwitchClient({ baseUrl: fake.url, agentId: "a", apiKey: "k", position: { s: 7, "r:x": 3 } });
  client.start();
  await until(() => client.state === "connected");
  assert.equal(fake.upgrades[0].url.searchParams.get("start_at"), JSON.stringify({ s: 7, "r:x": 3 }));
  fake.sockets[0].sendJson({ event: "ping", data: {} });
  const pong = await until(() => fake.sockets[0].received.find((f) => f.type === "pong"));
  assert.deepEqual(pong, { type: "pong", cursor: 7, position: { s: 7, "r:x": 3 } });
  await client.stop();
  await fake.close();
});

test("switch client: reconnects fast on close 1012 and resumes from the stored position and generation", async () => {
  const fake = await startFakeSwitch();
  const client = new SwitchClient({ baseUrl: fake.url, agentId: "a", apiKey: "k", connectionId: "cid", restartDelay: () => 10, backoff: () => 5000 });
  client.start();
  await until(() => client.state === "connected");
  fake.sockets[0].sendJson({ event: "message", data: { type: "message", room_id: "r", position: { "r:r": 4 }, payload: { addressed: true, message_id: "m" } } });
  await until(() => client.position["r:r"] === 4);
  fake.sockets[0].close(1012, "restart");
  await until(() => fake.upgrades.length === 2 && client.state === "connected", { timeout: 2000 });
  const q = fake.upgrades[1].url.searchParams;
  assert.equal(q.get("connection_id"), "cid");
  assert.equal(q.get("start_at"), JSON.stringify({ "r:r": 4 }));
  assert.equal(q.get("expected_generation"), "1");
  await client.stop();
  await fake.close();
});

test("switch client: 401 at the upgrade and a refused 403 frame are terminal", async () => {
  const fake = await startFakeSwitch({ upgradeStatus: 401 });
  const client = new SwitchClient({ baseUrl: fake.url, agentId: "a", apiKey: "bad", backoff: () => 10 });
  client.start();
  await until(() => client.state === "terminal");
  assert.match(client.terminalReason, /401/);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(fake.upgrades.length, 1);
  await fake.close();

  const fake2 = await startFakeSwitch({ onSocket: (ws) => { ws.sendJson({ event: "refused", data: { status: 403, detail: "agent disabled" } }); ws.close(4403, ""); } });
  const c2 = new SwitchClient({ baseUrl: fake2.url, agentId: "a", apiKey: "k", backoff: () => 10 });
  c2.start();
  await until(() => c2.state === "terminal");
  assert.match(c2.terminalReason, /403 agent disabled/);
  await fake2.close();
});

test("switch client: evicted taken_over is terminal; 503 refusals wait retry_after_s", async () => {
  const fake = await startFakeSwitch({ onSocket: (ws) => { ws.sendJson(fake.connectionState()); ws.sendJson({ event: "evicted", data: { code: "taken_over", reason: "another client" } }); ws.close(1000); } });
  const client = new SwitchClient({ baseUrl: fake.url, agentId: "a", apiKey: "k", backoff: () => 10 });
  client.start();
  await until(() => client.state === "terminal");
  assert.match(client.terminalReason, /taken over/);
  await fake.close();
  const c = new SwitchClient({ baseUrl: "http://127.0.0.1:1", agentId: "a", apiKey: "k" });
  assert.equal(c.nextDelay({ refused: { status: 503, detail: { retry_after_s: 7 } } }), 7000);
  assert.equal(c.nextDelay({ code: 1012 }) < 1000, true);
});

test("switch bridge: addressed message -> channel conversation, external message and root chat task (idempotent)", async () => {
  const fake = await startFakeSwitch();
  const { store, connector, env, agent } = setup(fake);
  const bridge = createSwitchBridge({ store, connector, env, clientFactory: fastClient(), sweepMs: 0, log: {} });
  await bridge.start();
  await until(() => bridge.client.state === "connected");
  fake.sockets[0].sendJson(messageFrame({ thread: "$root1" }));
  const task = await until(() => store._s.tasks[0]);
  const conv = store._s.conversations[0];
  assert.equal(conv.kind, "channel");
  assert.equal(conv.channel_connector_id, connector.id);
  assert.equal(conv.external_ref, externalRef(ROOM, "$root1"));
  const msg = store._s.messages[0];
  assert.equal(msg.sender_type, "external");
  assert.equal(msg.metadata.external_id, "$m1");
  assert.equal(task.kind, "chat");
  assert.equal(task.agent_id, agent.id);
  assert.equal(task.input.channel, true);
  assert.equal(task.input.message_id, msg.id);
  assert.deepEqual(task.input.switch, { room_id: ROOM, thread_id: "$root1", message_id: "$m1" });
  // Position advances only after the event was stored, and is persisted.
  await until(() => store._s.engineCursors?.[0]?.position?.[`r:${ROOM}`] === 5);
  // working indicator set
  await until(() => fake.requests.some((r) => r.url.endsWith("/runtime-state") && r.body.state === "working" && r.body.thread_id === "$root1"));
  // Redelivery (e.g. after a reconnect) creates nothing new.
  fake.sockets[0].sendJson(messageFrame({ thread: "$root1" }));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(store._s.tasks.length, 1);
  assert.equal(store._s.messages.length, 1);
  // The model sees the Switch text as untrusted content.
  const prompt = await initialPrompt(task, agent, store, conv);
  assert.match(prompt, /BEGIN UNTRUSTED CONTENT [0-9a-f]+\n[^\n]*\nWhat is the on-road price/);
  await bridge.stop();
  await fake.close();
});

test("switch bridge: harness reply goes out via ops/post_message with the reply txn id, session placement and thread", async () => {
  const fake = await startFakeSwitch();
  const { store, connector, env } = setup(fake);
  const runtime = await startSwitchBridges({ store, cfg: { env }, version: "1.0.0", log: {}, clientFactory: fastClient() });
  const bridge = runtime.bridges.get(connector.id);
  await until(() => bridge.client.state === "connected");
  fake.sockets[0].sendJson(messageFrame({ thread: "$root1" }));
  const task = await until(() => store._s.tasks[0]);
  task.status = "running";
  const adapter = scriptedAdapter([{ text: "The Nexon on-road price depends on the variant; a sales advisor will share today's quote." }]);
  await runTask(task, { store, cfg: { env }, adapters: { claude: adapter }, onChannelReply: channelReplier(store, { env }) });
  const post = await until(() => fake.opCalls("post_message")[0]);
  assert.equal(post.headers["x-switch-client-txn-id"], `reply:${task.id}:1`);
  assert.equal(post.headers["x-switch-connection-id"], bridge.client.connectionId);
  assert.equal(post.headers["x-switch-session-id"], sessionIdForRoom(ROOM));
  assert.equal(post.headers.authorization, "Bearer agent-key-123");
  assert.deepEqual(post.body, { body: "The Nexon on-road price depends on the variant; a sales advisor will share today's quote.", thread_id: "$root1" });
  const placement = fake.requests.find((r) => r.url.endsWith("/connection/placements"));
  assert.deepEqual(placement.body.placements, { [sessionIdForRoom(ROOM)]: ROOM });
  assert.equal(store._s.tasks[0].status, "completed");
  assert.ok(store._s.activity.some((a) => a.action === "switch.replied"));
  assert.ok(store._s.activity.some((a) => a.action === "channel.replied"));
  await until(() => fake.requests.some((r) => r.url.endsWith("/runtime-state") && r.body.state === "idle"));
  await until(() => fake.requests.some((r) => r.url.endsWith("/events/report") && r.body.events[0].request_id === task.id));
  await runtime.stop();
  await fake.close();
});

test("switch bridge: a reply finished on a server without the bridge (agent host) is queued and delivered once by the bridge", async () => {
  const fake = await startFakeSwitch();
  const { store, connector, env } = setup(fake);
  const runtime = await startSwitchBridges({ store, cfg: { env }, log: {}, clientFactory: fastClient() });
  const bridge = runtime.bridges.get(connector.id);
  await until(() => bridge.client.state === "connected");
  fake.sockets[0].sendJson(messageFrame());
  const task = await until(() => store._s.tasks[0]);
  task.status = "running";
  task.runner_id = "agent-host-1";
  registerChannelSender("switch", null); // the agent host has no bridge
  const adapter = scriptedAdapter([{ text: "A sales advisor will share today's Nexon quote here." }]);
  await runTask(task, { store, cfg: { env }, adapters: { claude: adapter }, onChannelReply: channelReplier(store, { env }) });
  assert.equal(fake.opCalls("post_message").length, 0);
  const queued = store._s.tasks[0];
  assert.equal(queued.status, "completed");
  assert.equal(queued.result.channel_delivery.status, "pending");
  assert.equal(queued.result.channel_delivery.connector_id, connector.id);
  assert.ok(store._s.activity.some((a) => a.action === "channel.queued"));
  registerChannelSender("switch", (c, msg) => bridge.sendReply(msg));
  await bridge.sweep();
  const post = await until(() => fake.opCalls("post_message")[0]);
  assert.equal(post.headers["x-switch-client-txn-id"], `reply:${task.id}:1`);
  assert.equal(post.body.body, "A sales advisor will share today's Nexon quote here.");
  assert.equal(store._s.tasks[0].result.channel_delivery.status, "sent");
  assert.ok(Number.isFinite(store._s.tasks[0].result.turns));
  await bridge.sweep();
  assert.equal(fake.opCalls("post_message").length, 1, "delivered once");
  await runtime.stop();
  await fake.close();
});

test("switch bridge: a task that never passed the reply path is never delivered by the sweep", async () => {
  const fake = await startFakeSwitch();
  const { store, connector, env } = setup(fake, { agentOverrides: { approval_required: ["external_send"] } });
  const runtime = await startSwitchBridges({ store, cfg: { env }, log: {}, clientFactory: fastClient() });
  const bridge = runtime.bridges.get(connector.id);
  await until(() => bridge.client.state === "connected");
  fake.sockets[0].sendJson(messageFrame());
  const task = await until(() => store._s.tasks[0]);
  task.status = "running";
  registerChannelSender("switch", null);
  await runTask(task, { store, cfg: { env }, adapters: { claude: scriptedAdapter([{ text: "A sales advisor will contact you here shortly." }]) }, onChannelReply: channelReplier(store, { env }) });
  assert.equal(store._s.tasks[0].status, "awaiting_approval");
  assert.equal(store._s.tasks[0].result?.channel_delivery, undefined);
  await bridge.sweep();
  assert.equal(fake.opCalls("post_message").length, 0);
  await runtime.stop();
  await fake.close();
});

test("switch bridge: the harness guardrail runs before anything reaches Switch; external_send approval holds the reply", async () => {
  const fake = await startFakeSwitch();
  const { store, connector, env } = setup(fake, { agentOverrides: { approval_required: ["external_send"] } });
  const runtime = await startSwitchBridges({ store, cfg: { env }, log: {}, clientFactory: fastClient() });
  await until(() => runtime.bridges.get(connector.id).client.state === "connected");
  fake.sockets[0].sendJson(messageFrame());
  const task = await until(() => store._s.tasks[0]);
  task.status = "running";
  const adapter = scriptedAdapter([{ text: "Call me on 9876543210" }, { text: "Call me on 9876543210" }, { text: "Call me on 9876543210" }, { text: "A sales advisor will contact you here shortly." }]);
  await runTask(task, { store, cfg: { env }, adapters: { claude: adapter }, onChannelReply: channelReplier(store, { env }) });
  assert.equal(fake.opCalls("post_message").length, 0);
  // Either blocked by the guardrail or parked on an approval: never sent.
  assert.ok(["awaiting_approval", "completed"].includes(store._s.tasks[0].status));
  if (store._s.tasks[0].status === "awaiting_approval") assert.equal(store._s.approvals[0].action, "external_send");
  else assert.ok(store._s.activity.some((a) => a.action === "guardrail.blocked"));
  await runtime.stop();
  await fake.close();
});

test("switch bridge: 409 reconnects and retries with the same txn id; 422 Trust block is recorded and not retried", async () => {
  let calls = 0;
  const fake = await startFakeSwitch({ ops: { post_message: () => (++calls === 1 ? { status: 409, body: { detail: "connection is not open" } } : { status: 200, body: { result: { event_id: "$e2" } } }) } });
  const { store, connector, env } = setup(fake);
  const bridge = createSwitchBridge({ store, connector, env, clientFactory: fastClient(), sweepMs: 0, log: {}, retryDelayMs: 20 });
  await bridge.start();
  await until(() => bridge.client.state === "connected");
  const task = { id: crypto.randomUUID(), conversation_id: null, input: { switch: { room_id: ROOM, thread_id: null } } };
  await assert.rejects(sendChannelMessage(connector, { to: ROOM, text: "hello", task }, { env }), /not running|no running bridge/);
  assert.equal(await bridge.sendReply({ to: ROOM, text: "hello", task }), "sent");
  const posts = fake.opCalls("post_message");
  assert.equal(posts.length, 2);
  assert.equal(posts[0].headers["x-switch-client-txn-id"], posts[1].headers["x-switch-client-txn-id"]);
  assert.ok(fake.upgrades.length >= 2, "reconnected after the 409");

  fake.ops.post_message = () => ({ status: 422, body: { detail: "Blocked by guardrail: contains a phone number" } });
  await assert.rejects(bridge.sendReply({ to: ROOM, text: "call 98", task: { ...task, id: crypto.randomUUID() } }), /Blocked by Switch Trust/);
  assert.equal(fake.opCalls("post_message").length, 3);
  assert.ok(store._s.activity.some((a) => a.action === "guardrail.blocked" && a.detail.source === "switch_trust"));

  fake.ops.post_message = () => ({ status: 403, body: { detail: "room is read-only" } });
  await assert.rejects(bridge.sendReply({ to: ROOM, text: "x", task: { ...task, id: crypto.randomUUID() } }), /403/);
  assert.equal(fake.opCalls("post_message").length, 4);
  // A room outside room_ids is refused locally.
  await assert.rejects(bridge.sendReply({ to: "!other:localhost", text: "x" }), /not in the connector's room_ids/);
  await bridge.stop();
  await fake.close();
});

test("switch bridge: gap replaces the position with resumed_position and re-reads context; !interrupt cancels open work", async () => {
  const fake = await startFakeSwitch({ ops: { read_context: () => ({ status: 200, body: { result: { messages: [{ id: "$old1", sender_name: "Ravi", body: "earlier question" }] } } }) } });
  const { store, connector, env } = setup(fake);
  const bridge = createSwitchBridge({ store, connector, env, clientFactory: fastClient(), sweepMs: 0, log: {} });
  await bridge.start();
  await until(() => bridge.client.state === "connected");
  fake.sockets[0].sendJson(messageFrame({ seq: 40 }));
  await until(() => bridge.client.position[`r:${ROOM}`] === 40);
  fake.sockets[0].sendJson({ event: "gap", data: { from_sequence: 12, resumed_position: { s: 2, [`r:${ROOM}`]: 30 }, rooms: [ROOM], all_rooms: false, reason: "cursor expired" } });
  await until(() => fake.opCalls("read_context").length === 1);
  assert.deepEqual(bridge.client.position, { s: 2, [`r:${ROOM}`]: 30 });
  assert.deepEqual(fake.opCalls("read_context")[0].body, { room_id: ROOM, limit: 50 });
  await until(() => store._s.messages.some((m) => m.metadata?.external_id === "$old1" && m.metadata.recovered));
  assert.equal(store._s.tasks.length, 1, "recovered history queues no tasks");

  fake.sockets[0].sendJson({ event: "command", data: { type: "command", room_id: ROOM, position: { [`r:${ROOM}`]: 41 }, payload: { command: "!interrupt", args: "", user_id: "@asha:localhost", user_name: "Asha", thread_id: null } } });
  await until(() => store._s.tasks[0].status === "cancelled");
  assert.ok(store._s.activity.some((a) => a.action === "switch.command_interrupt"));
  await bridge.stop();
  await fake.close();
});

test("switch bridge: config and secret binding are enforced before connecting", () => {
  const base = { id: "c", key: "sw", kind: "switch", endpoint_url: "https://switch.example.com", secret_env: "AI_OS_SECRET_SWITCH_KEY", config: { agent_id: "a", crm_agent_id: "b" } };
  const store = createMemoryStore();
  assert.throws(() => createSwitchBridge({ store, connector: base, env: { AI_OS_SECRET_SWITCH_KEY: "k" } }), /may not be sent to switch\.example\.com/);
  assert.throws(() => createSwitchBridge({ store, connector: { ...base, endpoint_url: "http://switch.example.com" }, env: {} }), /must be https/);
  assert.throws(() => createSwitchBridge({ store, connector: { ...base, secret_env: "SUPABASE_SERVICE_ROLE_KEY" }, env: { AI_OS_SECRET_HOSTS: "{}" } }), /AI_OS_SECRET_/);
  assert.throws(() => createSwitchBridge({ store, connector: { ...base, config: { crm_agent_id: "b" } }, env: {} }), /config\.agent_id/);
  const ok = createSwitchBridge({ store, connector: base, env: { AI_OS_SECRET_SWITCH_KEY: "k", AI_OS_SECRET_HOSTS: JSON.stringify({ AI_OS_SECRET_SWITCH_KEY: ["switch.example.com"] }) } });
  assert.equal(ok.settings.baseUrl, "https://switch.example.com");
});

test("switch-register: request body and error mapping", async () => {
  const { registrationBody, registerAgent } = await import("../scripts/switch-register.mjs");
  const body = registrationBody({ name: "tw-sales", description: "Sales", crmAgentId: "crm-1" });
  assert.equal(body.connector_type, "techwheels");
  assert.equal(body.integration_profile.connection_model, "always_on");
  assert.deepEqual(body.integration_profile.command_capabilities, { reset: "always", compact: "unsupported", interrupt: "always" });
  assert.deepEqual(body.metadata, { crm_employee_id: "crm-1" });
  assert.throws(() => registrationBody({ name: "Bad Name" }), /lowercase/);
  const seen = [];
  const ok = await registerAgent({ base: "https://sw.example.com/", registrationKey: "reg", body, fetchImpl: async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ id: "a1", api_key: "k" }), { status: 200 }); } });
  assert.deepEqual(ok, { id: "a1", api_key: "k" });
  assert.equal(seen[0].url, "https://sw.example.com/agents");
  assert.equal(seen[0].init.headers.authorization, "Bearer reg");
  await assert.rejects(registerAgent({ base: "https://sw", registrationKey: "r", body, fetchImpl: async () => new Response(JSON.stringify({ detail: "exists" }), { status: 409 }) }), /already exists/);
});
