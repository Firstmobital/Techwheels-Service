// Switch bridge, Mode A: Switch is the collaboration/transport engine (rooms,
// Slack/Teams bridges, Trust, routing); this server stays the brain and the
// CRM tables stay the system of record.
//
// Inbound: an addressed `message` frame becomes an external message in a
// channel conversation (connector kind 'switch', external_ref =
// room_id[:thread_id]) plus a root chat task for the connector's CRM agent.
// The harness frames that text as untrusted content when it builds the prompt
// (harness.initialPrompt -> untrusted.frameUntrusted), runs the guardrail and
// the external_send approval, then hands the reply to sendChannelMessage,
// whose 'switch' case calls sendReply() here: ops/post_message with an
// idempotency key derived from the task.
import crypto from "node:crypto";
import { SwitchClient, SwitchHttpError } from "./client.js";
import { secretForHost, hostOf } from "../secrets.js";
// Hard cuts (not clip(), whose truncation note would overrun column limits).
const clip = (v, n) => String(v ?? "").slice(0, n);

const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

export function switchSettings(connector, env = {}) {
  const c = connector.config || {};
  const base = String(connector.endpoint_url || "").replace(/\/+$/, "");
  if (!base) throw new Error(`Switch connector ${connector.key}: endpoint_url (Switch base URL) is not set`);
  const u = new URL(base);
  const localHttp = u.protocol === "http:" && LOOPBACK.has(hostOf(base)) && env.AI_OS_SWITCH_ALLOW_HTTP_LOCAL === "1";
  if (u.protocol !== "https:" && !localHttp) throw new Error(`Switch connector ${connector.key}: endpoint_url must be https`);
  if (!c.agent_id) throw new Error(`Switch connector ${connector.key}: config.agent_id (the Switch agent id) is not set`);
  const crmAgentId = c.crm_agent_id || (Array.isArray(c.agent_ids) ? c.agent_ids[0] : null);
  if (!crmAgentId) throw new Error(`Switch connector ${connector.key}: config.crm_agent_id (the AI Employee) is not set`);
  if (c.mode && c.mode !== "A") throw new Error(`Switch connector ${connector.key}: only mode 'A' is supported`);
  const apiKey = secretForHost(env, connector.secret_env, base);
  if (!apiKey) throw new Error(`Switch connector ${connector.key}: ${connector.secret_env || "secret_env"} is not set on this server`);
  return {
    baseUrl: base, switchAgentId: String(c.agent_id), crmAgentId, apiKey,
    roomIds: Array.isArray(c.room_ids) ? c.room_ids.map(String) : [],
  };
}

export function sessionIdForRoom(roomId) {
  return `tw-${crypto.createHash("sha256").update(String(roomId)).digest("hex").slice(0, 32)}`;
}

export function externalRef(roomId, threadId) {
  return threadId ? `${roomId}:${threadId}` : String(roomId);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createSwitchBridge({ store, connector, env = {}, version = "1.0.0", clientFactory, fetchImpl, log = console, retryDelayMs = 2000, sweepMs = 5000 }) {
  const s = switchSettings(connector, env);
  const refs = new Map(); // external_ref -> { room_id, thread_id }
  const pending = new Map(); // task id -> { room_id, thread_id, awaiting }
  const placed = new Map(); // session id -> room id
  let placedGeneration = null;
  let client = null;
  let sweepTimer = null;
  let stopped = false;

  const activity = (action, summary, detail = {}, extra = {}) => store.log({
    actor_type: "runner", actor_agent: s.crmAgentId, action, entity_type: "connector", entity_id: connector.id,
    summary: clip(summary, 400), detail: { connector: connector.key, ...detail }, ...extra,
  }).catch?.(() => {});
  const best = async (what, fn) => { try { return await fn(); } catch (err) { log.warn?.(`[switch ${connector.key}] ${what}: ${err.message}`); return null; } };

  function locate(ref, task) {
    const sw = task?.input?.switch;
    if (sw?.room_id) return { room_id: String(sw.room_id), thread_id: sw.thread_id || null };
    if (refs.has(ref)) return refs.get(ref);
    for (const r of s.roomIds) {
      if (ref === r) return { room_id: r, thread_id: null };
      if (ref.startsWith(`${r}:`)) return { room_id: r, thread_id: ref.slice(r.length + 1) || null };
    }
    return { room_id: ref, thread_id: null };
  }

  const roomAllowed = (roomId) => !s.roomIds.length || s.roomIds.includes(roomId);

  async function persist(patch) {
    await store.saveEngineCursor(connector.id, s.crmAgentId, { connection_id: client.connectionId, ...patch });
  }

  async function onMessage(data) {
    const p = data?.payload || {};
    const roomId = String(data?.room_id || "");
    if (!roomId || p.addressed === false || !p.message_id) return;
    if (!roomAllowed(roomId)) {
      await activity("switch.room_ignored", `Ignored a Switch message from room ${roomId}: not in the connector's room_ids`, { room_id: roomId });
      return;
    }
    const threadId = p.thread_id || null;
    const ref = externalRef(roomId, threadId);
    refs.set(ref, { room_id: roomId, thread_id: threadId });
    const conv = await store.findOrCreateChannelConversation(connector, ref, clip(`Switch ${p.room_name || roomId}${threadId ? " (thread)" : ""}`, 200), [s.crmAgentId]);
    if (conv.archived || conv.frozen_at) {
      await activity("switch.conversation_closed", "Switch message ignored: the conversation is frozen or archived", { conversation_id: conv.id });
      return;
    }
    const attachments = Array.isArray(p.attachments) ? p.attachments : [];
    const body = [String(p.body ?? ""), ...attachments.map((a) => `[attachment: ${clip(String(a.filename || "file"), 120)} (${a.mimetype || "unknown type"})]`)].join("\n").trim();
    const { duplicate, message } = await store.insertExternalMessage({
      conversation_id: conv.id, sender_type: "external",
      sender_label: clip(String(p.sender_name || p.sender || "Switch user"), 100),
      body: clip(body || "(empty message)", 4000),
      metadata: {
        external_id: String(p.message_id), platform: "switch", room_id: roomId, thread_id: threadId,
        sender: p.sender ?? null, sender_kind: p.sender_kind ?? null, sender_role: p.sender_role ?? null,
        on_behalf_of: p.on_behalf_of ?? null, routed_reason: p.routed_reason ?? null, follow_up: p.follow_up ?? null,
      },
    });
    if (duplicate) return; // redelivered after a reconnect: already stored and queued
    const settings = await store.getSettings();
    if (settings?.execution_enabled !== true) {
      await activity("switch.execution_disabled", "Switch message stored; no task queued because execution is disabled", { conversation_id: conv.id });
      return;
    }
    const task = await store.insertTask({
      title: clip(`Reply on ${connector.name || "Switch"}`, 200), instruction: clip(body || "(empty message)", 4000), kind: "chat",
      agent_id: s.crmAgentId, conversation_id: conv.id, priority: 5,
      input: { message_id: message.id, channel: true, platform: "switch", connector_id: connector.id, switch: { room_id: roomId, thread_id: threadId, message_id: String(p.message_id) } },
    });
    pending.set(task.id, { room_id: roomId, thread_id: threadId, awaiting: false });
    await best("runtime-state", () => client.runtimeState({ room_id: roomId, state: "working", thread_id: threadId, detail: "Techwheels AI Employee is on it" }));
  }

  async function onCommand(data) {
    const p = data?.payload || {};
    const roomId = String(data?.room_id || "");
    const command = String(p.command || "").replace(/^!/, "").toLowerCase();
    if (!roomId || !["interrupt", "reset"].includes(command)) return;
    const threadId = p.thread_id || null;
    const ref = externalRef(roomId, threadId);
    const conv = await store.findOrCreateChannelConversation(connector, ref, clip(`Switch ${roomId}`, 200), [s.crmAgentId]);
    const who = clip(String(p.user_name || p.user_id || "a Switch user"), 100);
    const cancelled = await store.cancelConversationTasks(conv.id, s.crmAgentId, `Cancelled from Switch (!${command} by ${who})`);
    for (const id of cancelled) pending.delete(id);
    if (command === "reset") {
      await store.postMessage({ conversation_id: conv.id, sender_type: "system", sender_label: "AI OS", body: `Switch !reset by ${who}: open work was cancelled.`, metadata: { switch_command: "reset" } });
    }
    await activity(`switch.command_${command}`, `!${command} from Switch by ${who}: ${cancelled.length} task(s) cancelled`, { conversation_id: conv.id, tasks: cancelled });
    await best("runtime-state", () => client.runtimeState({ room_id: roomId, state: "idle", thread_id: threadId }));
  }

  async function onEvent({ event, data }) {
    if (event === "message") return onMessage(data);
    if (event === "command") return onCommand(data);
    if (event === "room_join" || event === "room_leave") {
      return activity(`switch.${event}`, `Switch agent ${event === "room_join" ? "joined" : "left"} room ${data?.room_id}`, { room_id: data?.room_id });
    }
    return undefined;
  }

  // A gap means events were lost (retention, or the server moved the agent's
  // position). The client has already replaced its position with
  // resumed_position; here the recent room history is re-read so the CRM
  // conversation is not missing context. Recovered messages are stored as
  // external messages (deduplicated, framed as untrusted when prompted) but no
  // tasks are queued for them.
  async function onGap(gap) {
    const rooms = gap?.all_rooms ? [...new Set([...s.roomIds, ...[...refs.values()].map((r) => r.room_id)])] : (gap?.rooms || []);
    await activity("switch.gap", `Switch stream gap (${clip(String(gap?.reason || "unknown"), 200)}); re-reading ${rooms.length} room(s)`, { from_sequence: gap?.from_sequence ?? null, rooms });
    for (const roomId of rooms.filter(roomAllowed)) {
      const ctx = await best("read_context", () => client.op("read_context", { room_id: roomId, limit: 50 }));
      const items = Array.isArray(ctx) ? ctx : Array.isArray(ctx?.messages) ? ctx.messages : Array.isArray(ctx?.events) ? ctx.events : [];
      if (!items.length) continue;
      const conv = await store.findOrCreateChannelConversation(connector, externalRef(roomId, null), clip(`Switch ${roomId}`, 200), [s.crmAgentId]);
      for (const m of items) {
        const id = m.id || m.message_id || m.event_id;
        if (!id || !m.body) continue;
        await store.insertExternalMessage({
          conversation_id: conv.id, sender_type: "external", sender_label: clip(String(m.sender_name || m.sender || "Switch"), 100),
          body: clip(String(m.body), 4000), metadata: { external_id: String(id), platform: "switch", room_id: roomId, recovered: true },
        });
      }
    }
  }

  async function ensurePlaced(roomId) {
    const sid = sessionIdForRoom(roomId);
    if (placedGeneration === client.generation && placed.get(sid) === roomId) return sid;
    if (placedGeneration !== client.generation) placed.clear();
    placed.set(sid, roomId);
    const res = await client.setPlacements(Object.fromEntries(placed));
    if (res?.refused && Object.keys(res.refused).includes(roomId)) {
      placed.delete(sid);
      throw new Error(`Switch refused room ${roomId}: ${clip(String(res.refused[roomId]), 200)}`);
    }
    placedGeneration = client.generation;
    return sid;
  }

  async function waitConnected(ms = 15000) {
    const until = Date.now() + ms;
    while (client.state !== "connected" && Date.now() < until && client.state !== "terminal" && !stopped) await sleep(200);
    if (client.state !== "connected") throw new Error(`Switch connection is ${client.state}${client.terminalReason ? ` (${client.terminalReason})` : ""}`);
  }

  // The reply key follows the CRM message the harness just stored for this
  // reply (client_txn_id 'task:<task_id>:<n>' -> 'reply:<task_id>:<n>'), so a
  // retried delivery of the same reply is deduplicated by Switch.
  async function resolveReply(ref, roomId, text, task) {
    let conversationId = task?.conversation_id || null;
    if (!conversationId) {
      const conv = await best("conversation", () => store.findOrCreateChannelConversation(connector, ref, clip(`Switch ${roomId}`, 200), [s.crmAgentId]));
      conversationId = conv?.id || null;
    }
    const recent = conversationId ? (await best("recent messages", () => store.recentMessages(conversationId, 20))) || [] : [];
    const mine = recent.filter((m) => m.sender_type === "agent" && /^task:[^:]+:\d+$/.test(m.client_txn_id || "")
      && (task?.id ? m.task_id === task.id : String(m.body || "").startsWith(text))).at(-1);
    if (mine) {
      const [, taskId, n] = mine.client_txn_id.split(":");
      return { txnId: `reply:${taskId}:${n}`, taskId };
    }
    if (task?.id) return { txnId: `reply:${task.id}:1`, taskId: task.id };
    return { txnId: `reply:h-${crypto.createHash("sha256").update(`${roomId}\n${text}`).digest("hex").slice(0, 40)}`, taskId: null };
  }

  // Called through sendChannelMessage (tools/channels.js) after the harness
  // has run the outbound guardrail and any external_send approval.
  async function sendReply({ to, text, task }) {
    const { room_id: roomId, thread_id: threadId } = locate(String(to || ""), task);
    if (!roomAllowed(roomId)) throw new Error(`Switch room ${roomId} is not in the connector's room_ids`);
    const { txnId, taskId } = await resolveReply(String(to || ""), roomId, text, task);
    let attempt = 0;
    for (;;) {
      attempt++;
      try {
        await waitConnected();
        const sessionId = await ensurePlaced(roomId);
        const result = await client.op("post_message", { body: text, ...(threadId ? { thread_id: threadId } : {}) }, { txnId, sessionId });
        if (result?.trust) await activity("switch.trust", `Switch Trust ${result.trust.outcome || "flagged"} the reply`, { trust: result.trust, task_id: taskId });
        if (taskId) await finishTask(taskId, { replied: true });
        await activity("switch.replied", `Reply posted to Switch room ${roomId}`, { room_id: roomId, thread_id: threadId, event_id: result?.event_id ?? null, txn_id: txnId, task_id: taskId });
        return "sent";
      } catch (err) {
        if (!(err instanceof SwitchHttpError)) {
          if (attempt < 3 && /connection is (connecting|backoff|disconnected)/.test(err.message)) { await sleep(retryDelayMs); continue; }
          throw err;
        }
        const detail = typeof err.detail === "string" ? err.detail : JSON.stringify(err.detail ?? "");
        if (err.status === 422 && /guardrail|trust|blocked/i.test(detail)) {
          await store.log({ actor_type: "runner", actor_agent: s.crmAgentId, action: "guardrail.blocked", entity_type: "task", entity_id: taskId,
            summary: clip(`Switch Trust blocked the reply: ${detail}`, 400), detail: { channel: "switch", source: "switch_trust", connector: connector.key } });
          if (taskId) await finishTask(taskId, { replied: false });
          throw new Error(`Blocked by Switch Trust: ${clip(detail, 300)}`);
        }
        if (err.status === 403 || err.status === 400 || err.status === 404 || err.status === 422) throw err; // no retry
        if (attempt >= 4) throw err;
        if (err.status === 409) { client.ws?.close(4000, "reconnect after 409"); await sleep(retryDelayMs); continue; } // same txn id
        if (err.status === 429 || err.status === 502) { await sleep(retryDelayMs * 2 ** (attempt - 1)); continue; }
        if (err.status === 503) { const s2 = Number(err.detail?.retry_after_s); await sleep(Number.isFinite(s2) && s2 > 0 ? Math.min(s2, 30) * 1000 : retryDelayMs); continue; }
        throw err;
      }
    }
  }

  async function finishTask(taskId, { replied }) {
    const p = pending.get(taskId);
    if (!p) return;
    pending.delete(taskId);
    await best("runtime-state", () => client.runtimeState({ room_id: p.room_id, state: "idle", thread_id: p.thread_id }));
    const task = await best("task", () => store.getTask(taskId));
    if (!task) return;
    const cost = Number(task.result?.cost_usd);
    await best("events/report", () => client.reportEvents(p.room_id, [{
      type: "llm_call", model: String(task.result?.model || "techwheels-agent"), messages: [], response: replied ? "reply posted" : `task ${task.status}`,
      request_id: String(taskId), timestamp: new Date().toISOString(),
      usage: { turns: Number(task.result?.turns) || 0 }, ...(Number.isFinite(cost) ? { cost } : {}),
    }]));
  }

  // Replies finished on another execution server (the agent host) after the
  // guardrail and any approval: channelReplier queued them on the task.
  const delivering = new Set();
  async function deliverQueued() {
    const tasks = (await best("pending deliveries", () => store.pendingChannelDeliveries(connector.id))) || [];
    for (const t of tasks) {
      if (delivering.has(t.id)) continue;
      delivering.add(t.id);
      const d = t.result.channel_delivery;
      const mark = (patch) => best("delivery status", () => store.updateTask(t.id, { result: { ...t.result, channel_delivery: { ...d, ...patch } } }, { onlyIfStatus: ["completed"] }));
      try {
        const conv = await store.getConversation(t.conversation_id);
        const msg = ((await store.recentMessages(t.conversation_id, 50)) || [])
          .filter((m) => m.sender_type === "agent" && m.task_id === t.id).at(-1);
        if (conv?.channel_connector_id !== connector.id || !conv.external_ref || !msg) {
          await mark({ status: "failed", error: "conversation or reply not found", finished_at: new Date().toISOString() });
          continue;
        }
        await sendReply({ to: conv.external_ref, text: String(msg.body || "").slice(0, 4000), task: t });
        await mark({ status: "sent", sent_at: new Date().toISOString() });
      } catch (err) {
        const attempts = (Number(d.attempts) || 0) + 1;
        log.warn?.(`[switch ${connector.key}] queued reply for task ${t.id}: ${err.message}`);
        await mark(attempts >= 5 ? { status: "failed", attempts, error: clip(err.message, 300), finished_at: new Date().toISOString() } : { attempts, error: clip(err.message, 300) });
      } finally {
        delivering.delete(t.id);
      }
    }
  }

  // Tasks that end without a reply (failed, cancelled, reply held back) still
  // need Switch's "working" indicator cleared; approvals show awaiting-input.
  async function sweep() {
    await deliverQueued();
    for (const [taskId, p] of [...pending]) {
      const t = await best("task", () => store.getTask(taskId));
      if (!t) { pending.delete(taskId); continue; }
      if (t.status === "awaiting_approval" && !p.awaiting) {
        p.awaiting = true;
        await best("runtime-state", () => client.runtimeState({ room_id: p.room_id, state: "awaiting-input", thread_id: p.thread_id, detail: "Waiting for approval in Techwheels" }));
      } else if (TERMINAL.has(t.status)) {
        // Give the harness a moment to deliver the reply before calling it done.
        if (!p.endedAt) { p.endedAt = Date.now(); continue; }
        if (Date.now() - p.endedAt > 10_000) await finishTask(taskId, { replied: false });
      }
    }
  }

  return {
    connector,
    settings: { baseUrl: s.baseUrl, switchAgentId: s.switchAgentId, crmAgentId: s.crmAgentId, roomIds: s.roomIds },
    get client() { return client; },
    pending,
    sendReply,
    sweep,
    async start() {
      const cursor = await store.getEngineCursor(connector.id, s.crmAgentId);
      const opts = {
        baseUrl: s.baseUrl, agentId: s.switchAgentId, apiKey: s.apiKey,
        connectionId: cursor?.connection_id || crypto.randomUUID(),
        position: cursor?.position || {}, generation: cursor?.generation ?? null,
        clientVersion: version, fetchImpl, onEvent, onGap, persist,
        log: (kind, msg) => log.info?.(`[switch ${connector.key}] ${kind}: ${msg}`),
      };
      client = clientFactory ? clientFactory(opts) : new SwitchClient(opts);
      await store.saveEngineCursor(connector.id, s.crmAgentId, { connection_id: client.connectionId, position: client.position, generation: client.generation });
      client.on("state", (state, detail) => {
        if (state === "connected") {
          best("connector status", () => store.updateConnector(connector.id, { status: "ok", status_detail: `Connected to Switch ${detail?.server_version || ""}`.trim(), last_checked_at: new Date().toISOString() }));
          if (client.serverVersion) best("cursor", () => persist({ server_version: client.serverVersion }));
        } else if (state === "terminal") {
          best("connector status", () => store.updateConnector(connector.id, { status: "error", status_detail: clip(`Switch bridge stopped: ${detail}`, 500), last_checked_at: new Date().toISOString() }));
          activity("switch.terminal", `Switch bridge stopped: ${detail}`, { reason: String(detail) });
        }
      });
      client.start();
      if (sweepMs > 0) { sweepTimer = setInterval(() => { sweep().catch(() => {}); }, sweepMs); sweepTimer.unref?.(); }
      return this;
    },
    async stop() {
      stopped = true;
      clearInterval(sweepTimer);
      await client?.stop();
    },
  };
}
