// Switch agent-protocol client (Mode A: Switch carries the conversation, this
// server does the thinking). One instance holds one agent's WebSocket:
//   {base}/agents/{agent_id}/connection/ws  (Bearer agent key at the upgrade)
// and wraps the REST calls the bridge needs (ops, runtime-state, typing,
// events/report, connection placements).
//
// Written from the protocol description in docs/ai-os-platform/SWITCH_INTEGRATION.md.
// The WebSocket is implemented here on node:http/node:https (RFC 6455 client
// side, text frames only) because Node's global WebSocket cannot send an
// Authorization header. This module is never imported by src/edge.js.
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import { EventEmitter } from "node:events";

export const PROTOCOL_SPEAKS = 9;
export const PROTOCOL_ACCEPTS = 8;
export const CLIENT_NAME = "techwheels-agent-server";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
const TXN_RE = /^reply:[A-Za-z0-9:_-]+$/;

// ── WebSocket framing (RFC 6455) ─────────────────────────────────────────────

export const OP = { CONT: 0, TEXT: 1, BINARY: 2, CLOSE: 8, PING: 9, PONG: 10 };

export function encodeFrame(opcode, payload = Buffer.alloc(0), { mask = true } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  const len = data.length;
  const head = [0x80 | opcode];
  let ext = Buffer.alloc(0);
  const maskBit = mask ? 0x80 : 0;
  if (len < 126) head.push(maskBit | len);
  else if (len < 65536) { head.push(maskBit | 126); ext = Buffer.alloc(2); ext.writeUInt16BE(len); }
  else { head.push(maskBit | 127); ext = Buffer.alloc(8); ext.writeBigUInt64BE(BigInt(len)); }
  if (!mask) return Buffer.concat([Buffer.from(head), ext, data]);
  const key = crypto.randomBytes(4);
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) out[i] = data[i] ^ key[i & 3];
  return Buffer.concat([Buffer.from(head), ext, key, out]);
}

export function closePayload(code, reason = "") {
  const r = Buffer.from(String(reason).slice(0, 120), "utf8");
  const b = Buffer.alloc(2 + r.length);
  b.writeUInt16BE(code);
  r.copy(b, 2);
  return b;
}

// Incremental frame reader. push(chunk) returns complete frames
// [{ opcode, payload }] with continuation frames already joined.
export class FrameReader {
  constructor({ maxBytes = MAX_MESSAGE_BYTES } = {}) {
    this.buf = Buffer.alloc(0);
    this.maxBytes = maxBytes;
    this.partial = null; // { opcode, parts: [], size }
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    for (;;) {
      if (this.buf.length < 2) break;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) { if (this.buf.length < 4) break; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (this.buf.length < 10) break;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(this.maxBytes)) throw new Error("WebSocket frame too large");
        len = Number(big); off = 10;
      }
      if (len > this.maxBytes) throw new Error("WebSocket frame too large");
      const masked = (b1 & 0x80) !== 0;
      const need = off + (masked ? 4 : 0) + len;
      if (this.buf.length < need) break;
      let payload = this.buf.subarray(off + (masked ? 4 : 0), need);
      if (masked) {
        const key = this.buf.subarray(off, off + 4);
        const un = Buffer.alloc(len);
        for (let i = 0; i < len; i++) un[i] = payload[i] ^ key[i & 3];
        payload = un;
      } else payload = Buffer.from(payload);
      this.buf = this.buf.subarray(need);
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      if (opcode >= 8) { out.push({ opcode, payload }); continue; } // control frames are never fragmented
      if (opcode !== OP.CONT) this.partial = { opcode, parts: [payload], size: payload.length };
      else if (this.partial) { this.partial.parts.push(payload); this.partial.size += payload.length; }
      else throw new Error("WebSocket continuation without a start frame");
      if (this.partial.size > this.maxBytes) throw new Error("WebSocket message too large");
      if (fin) { out.push({ opcode: this.partial.opcode, payload: Buffer.concat(this.partial.parts) }); this.partial = null; }
    }
    return out;
  }
}

export class HandshakeError extends Error {
  constructor(status, body, headers = {}) {
    super(`WebSocket upgrade refused: HTTP ${status}${body ? ` ${String(body).slice(0, 200)}` : ""}`);
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}

// Opens a client WebSocket with custom headers. Resolves to an EventEmitter
// with send(text), close(code, reason), and events message(text),
// close({code, reason}), error(err).
export function openWebSocket(url, { headers = {}, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const secure = u.protocol === "wss:";
    const key = crypto.randomBytes(16).toString("base64");
    const req = (secure ? https : http).request({
      protocol: secure ? "https:" : "http:", hostname: u.hostname.replace(/^\[|\]$/g, ""), port: u.port || (secure ? 443 : 80),
      path: `${u.pathname}${u.search}`, method: "GET",
      headers: { ...headers, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": key },
    });
    const timer = setTimeout(() => { req.destroy(new Error("WebSocket upgrade timed out")); }, timeoutMs);
    req.on("error", (err) => { clearTimeout(timer); reject(err); });
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { if (body.length < 4096) body += c; });
      res.on("end", () => { clearTimeout(timer); reject(new HandshakeError(res.statusCode, body, res.headers)); });
    });
    req.on("upgrade", (res, socket, head) => {
      clearTimeout(timer);
      const expected = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
      if (res.headers["sec-websocket-accept"] !== expected) {
        socket.destroy();
        reject(new Error("WebSocket upgrade: bad Sec-WebSocket-Accept"));
        return;
      }
      resolve(wrapSocket(socket, head, { mask: true }));
    });
    req.end();
  });
}

// Shared by the client above and by test servers (mask:false on the server side).
export function wrapSocket(socket, head, { mask }) {
  const ws = new EventEmitter();
  const reader = new FrameReader();
  let closed = false;
  let closeSent = false;
  let closeInfo = { code: 1006, reason: "" };
  socket.setNoDelay?.(true);
  const finish = () => {
    if (closed) return;
    closed = true;
    ws.emit("close", closeInfo);
  };
  const write = (buf) => { if (!socket.destroyed) socket.write(buf); };
  ws.send = (text) => { if (!closed && !closeSent) write(encodeFrame(OP.TEXT, text, { mask })); };
  ws.ping = (data = "") => { if (!closed && !closeSent) write(encodeFrame(OP.PING, data, { mask })); };
  ws.close = (code = 1000, reason = "") => {
    if (closed) return;
    if (!closeSent) { closeSent = true; closeInfo = { code, reason }; write(encodeFrame(OP.CLOSE, closePayload(code, reason), { mask })); }
    setTimeout(() => socket.destroy(), 1000).unref?.();
  };
  ws.terminate = () => { socket.destroy(); };
  Object.defineProperty(ws, "closed", { get: () => closed });
  const onData = (chunk) => {
    let frames;
    try { frames = reader.push(chunk); } catch (err) { ws.emit("error", err); ws.close(1009, "too large"); return; }
    for (const f of frames) {
      if (f.opcode === OP.TEXT) ws.emit("message", f.payload.toString("utf8"));
      else if (f.opcode === OP.BINARY) ws.emit("binary", f.payload);
      else if (f.opcode === OP.PING) write(encodeFrame(OP.PONG, f.payload, { mask }));
      else if (f.opcode === OP.CLOSE) {
        const code = f.payload.length >= 2 ? f.payload.readUInt16BE(0) : 1005;
        const reason = f.payload.length > 2 ? f.payload.subarray(2).toString("utf8") : "";
        if (!closeSent) { closeSent = true; write(encodeFrame(OP.CLOSE, f.payload.subarray(0, 2), { mask })); }
        closeInfo = { code, reason };
        socket.end();
        setTimeout(() => socket.destroy(), 500).unref?.();
      }
    }
  };
  socket.on("data", onData);
  socket.on("error", (err) => ws.emit("error", err));
  socket.on("close", finish);
  // Bytes that arrived with the 101 response: handled on the next macrotask,
  // once the caller has attached its listeners.
  if (head?.length) setImmediate(() => onData(head));
  return ws;
}

// ── Positions ────────────────────────────────────────────────────────────────

// Per-key maximum. Positions only move forward, except when a gap frame
// replaces them with resumed_position.
export function mergePosition(current = {}, incoming = {}) {
  const out = { ...(current || {}) };
  for (const [k, v] of Object.entries(incoming || {})) {
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    if (!(k in out) || n > Number(out[k])) out[k] = n;
  }
  return out;
}

export function protocolCompatible(state, { speaks = PROTOCOL_SPEAKS } = {}) {
  const c = state?.server?.contracts?.["agent-protocol"];
  const serverSpeaks = Number(c?.speaks ?? state?.protocol);
  const serverAccepts = Number(c?.accepts ?? serverSpeaks);
  if (!Number.isFinite(serverSpeaks)) return { ok: false, reason: "server did not declare its agent-protocol revision" };
  if (speaks < serverAccepts || speaks > serverSpeaks) {
    return { ok: false, reason: `server agent-protocol range ${serverAccepts}..${serverSpeaks} does not include revision ${speaks}` };
  }
  return { ok: true, serverSpeaks, serverAccepts };
}

export function wsUrl(baseUrl, agentId, params) {
  const u = new URL(String(baseUrl).replace(/\/+$/, "") + `/agents/${encodeURIComponent(agentId)}/connection/ws`);
  u.protocol = u.protocol === "https:" ? "wss:" : u.protocol === "http:" ? "ws:" : u.protocol;
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  return u.toString();
}

export class SwitchHttpError extends Error {
  constructor(status, detail, body) {
    super(`Switch HTTP ${status}: ${typeof detail === "string" ? detail : JSON.stringify(detail ?? body ?? "").slice(0, 300)}`);
    this.status = status;
    this.detail = detail;
    this.body = body;
  }
  get code() { return typeof this.detail === "object" && this.detail ? this.detail.code : undefined; }
}

// ── Client ───────────────────────────────────────────────────────────────────

export function backoffDelay(failures, random = Math.random) {
  const ceiling = Math.min(30_000, 1000 * 2 ** Math.max(0, failures - 1));
  return Math.max(1000, Math.round(ceiling / 2 + random() * (ceiling / 2)));
}

// states: idle | connecting | connected | backoff | stopped | terminal
export class SwitchClient extends EventEmitter {
  constructor(opts) {
    super();
    this.baseUrl = String(opts.baseUrl).replace(/\/+$/, "");
    this.agentId = opts.agentId;
    this.apiKey = opts.apiKey;
    this.connectionId = opts.connectionId || crypto.randomUUID();
    this.position = { ...(opts.position || {}) };
    this.generation = opts.generation ?? null;
    this.filter = opts.filter || "addressed";
    this.clientVersion = opts.clientVersion || "1.0.0";
    this.onEvent = opts.onEvent || (async () => {});
    this.onGap = opts.onGap || (async () => {});
    this.persist = opts.persist || (async () => {});
    this.log = opts.log || (() => {});
    this.fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));
    this.random = opts.random || Math.random;
    this.silenceMs = opts.silenceMs ?? 75_000;
    this.stableMs = opts.stableMs ?? 30_000;
    this.backoff = opts.backoff || ((n) => backoffDelay(n, this.random));
    this.restartDelay = opts.restartDelay || (() => 250 + Math.round(this.random() * 500));
    this.state = "idle";
    this.terminalReason = null;
    this.serverVersion = null;
    this.failures = 0;
    this.ws = null;
    this.chain = Promise.resolve();
    this.lastPongPersist = 0;
  }

  authHeaders(extra = {}) {
    return { authorization: `Bearer ${this.apiKey}`, ...extra };
  }

  setState(state, detail) {
    this.state = state;
    this.emit("state", state, detail);
  }

  start() {
    if (this.loop) return this.loop;
    this.stopped = false;
    this.loop = this.run().finally(() => { this.loop = null; });
    return this.loop;
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.waitTimer);
    this.waitResolve?.();
    this.ws?.close(1000, "client stopping");
    await this.loop?.catch(() => {});
    await this.chain.catch(() => {});
    if (this.state !== "terminal") this.setState("stopped");
  }

  wait(ms) {
    return new Promise((resolve) => {
      this.waitResolve = resolve;
      this.waitTimer = setTimeout(resolve, ms);
    });
  }

  terminal(reason) {
    this.terminalReason = reason;
    this.stopped = true;
    this.setState("terminal", reason);
    this.log("terminal", reason);
  }

  async run() {
    while (!this.stopped) {
      const outcome = await this.connectOnce().catch((err) => ({ error: err }));
      if (this.stopped) break;
      const delay = this.nextDelay(outcome);
      if (delay == null) break;
      this.setState("backoff", { delay, outcome: summarize(outcome) });
      await this.wait(delay);
    }
  }

  // Decides what happens after a connection attempt or a dropped connection.
  // Returns the wait in ms, or null to stop for good.
  nextDelay(outcome) {
    if (this.stopped) return null;
    const err = outcome?.error;
    if (err instanceof HandshakeError) {
      if (err.status === 401 || err.status === 403) { this.terminal(`credentials rejected (HTTP ${err.status})`); return null; }
      this.failures++;
      if (err.status === 503) return retryAfterMs(err.body) ?? this.backoff(this.failures);
      return this.backoff(this.failures);
    }
    if (err) { this.failures++; return this.backoff(this.failures); }
    const { code, refused, evicted, stableFor } = outcome || {};
    if (stableFor >= this.stableMs) this.failures = 0;
    if (refused) {
      const status = Number(refused.status);
      if (status === 401 || status === 403) { this.terminal(`connection refused: HTTP ${status} ${detailText(refused.detail)}`); return null; }
      if (status === 409 && /taken_over/.test(JSON.stringify(refused.detail ?? ""))) { this.terminal("connection taken over by another client"); return null; }
      if (status === 409) this.generation = null; // a stale expected_generation: reopen without it
      this.failures++;
      if (status === 503) return retryAfterMs(refused.detail) ?? this.backoff(this.failures);
      return this.backoff(this.failures);
    }
    if (evicted?.code === "taken_over") { this.terminal("connection taken over by another client"); return null; }
    if (evicted?.code === "account_suspended") { this.terminal("account suspended"); return null; }
    if (code === 4401 || code === 4403) { this.terminal(`credentials rejected (close ${code})`); return null; }
    if (code === 1012) return this.restartDelay();
    if (code === 4503) { this.failures++; return this.backoff(this.failures); }
    this.failures++;
    return this.backoff(this.failures);
  }

  connectOnce() {
    this.setState("connecting");
    this.broken = false;
    const url = wsUrl(this.baseUrl, this.agentId, {
      connection_id: this.connectionId, scope: "all", filter: this.filter,
      start_at: Object.keys(this.position).length ? JSON.stringify(this.position) : "head",
      protocol: PROTOCOL_SPEAKS, protocol_accepts: PROTOCOL_ACCEPTS,
      client: CLIENT_NAME, client_version: this.clientVersion,
      expected_generation: this.generation ?? undefined,
    });
    return openWebSocket(url, { headers: this.authHeaders() }).then((ws) => new Promise((resolve) => {
      this.ws = ws;
      const openedAt = Date.now();
      const outcome = { code: null, refused: null, evicted: null, stableFor: 0 };
      let silence;
      const arm = () => {
        clearTimeout(silence);
        silence = setTimeout(() => { this.log("silence", `no frame for ${this.silenceMs}ms; reconnecting`); ws.close(4000, "silent"); setTimeout(() => ws.terminate(), 2000).unref?.(); }, this.silenceMs);
        silence.unref?.();
      };
      arm();
      ws.on("message", (text) => {
        arm();
        let frame;
        try { frame = JSON.parse(text); } catch { this.log("bad-frame", "ignored a frame that is not JSON"); return; }
        this.handleFrame(frame, ws, outcome);
      });
      ws.on("error", (err) => this.log("ws-error", err.message));
      ws.on("close", ({ code, reason }) => {
        clearTimeout(silence);
        this.ws = null;
        outcome.code = code;
        outcome.reason = reason;
        outcome.stableFor = Date.now() - openedAt;
        if (this.state === "connected") this.setState("disconnected", { code, reason });
        // Let in-flight frame handling finish before deciding what is next.
        this.chain.catch(() => {}).then(() => resolve(outcome));
      });
    }));
  }

  handleFrame(frame, ws, outcome) {
    const { event, data } = frame || {};
    switch (event) {
      case "connection_state": {
        const check = protocolCompatible(data);
        this.serverVersion = data?.server?.version ?? null;
        if (!check.ok) {
          this.terminal(`protocol mismatch: ${check.reason}`);
          ws.close(1000, "protocol mismatch");
          return;
        }
        if (data.generation != null) this.generation = data.generation;
        this.position = mergePosition(this.position, data.position);
        this.failures = Math.min(this.failures, 1);
        this.setState("connected", { generation: this.generation, server_version: this.serverVersion });
        this.enqueue(() => this.persist({ position: this.position, generation: this.generation, connection_id: this.connectionId, server_version: this.serverVersion }));
        return;
      }
      case "ping": {
        // Pongs carry the position the client has durably handled so far.
        const position = this.position;
        ws.send(JSON.stringify({ type: "pong", cursor: Number(position.s ?? 0), position }));
        if (Date.now() - this.lastPongPersist > 60_000) {
          this.lastPongPersist = Date.now();
          this.enqueue(() => this.persist({ last_pong_at: new Date().toISOString() }));
        }
        return;
      }
      case "refused":
        outcome.refused = data || {};
        this.log("refused", `${data?.status} ${detailText(data?.detail)}`);
        return;
      case "evicted":
        outcome.evicted = data || {};
        this.log("evicted", `${data?.code}: ${data?.reason || ""}`);
        return;
      case "gap":
        this.enqueue(async () => {
          this.position = { ...(data?.resumed_position || {}) };
          await this.persist({ position: this.position });
          await this.onGap(data);
        });
        return;
      case "message": case "command": case "room_join": case "room_leave":
      case "approval_outcome": case "session_command": case "subscription_changed": case "room_released":
        this.enqueue(async () => {
          await this.onEvent({ event, data, id: frame.id });
          // Only after the event is durably handled does the position move.
          if (data?.position) {
            this.position = mergePosition(this.position, data.position);
            await this.persist({ position: this.position });
          }
        });
        return;
      default:
        this.log("frame", `ignored unknown frame ${event}`);
    }
  }

  // Frames are handled one at a time, in order. A failing handler leaves the
  // position where it was, so the event is delivered again after a reconnect.
  enqueue(fn) {
    this.chain = this.chain.then(() => (this.broken ? undefined : fn())).catch((err) => {
      this.broken = true;
      this.log("handler-error", err.message);
      this.ws?.close(4000, "handler failed");
      throw err;
    }).catch(() => {});
    return this.chain;
  }

  // ── REST ──
  async request(method, path, body, headers = {}) {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: this.authHeaders({ ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) throw new SwitchHttpError(res.status, json?.detail ?? text.slice(0, 300), json);
    return json;
  }

  agentPath(rest) { return `/agents/${encodeURIComponent(this.agentId)}${rest}`; }

  listOps() { return this.request("GET", this.agentPath("/ops")); }

  async op(name, args = {}, { txnId, sessionId } = {}) {
    if (txnId && (!TXN_RE.test(txnId) || txnId.length > 200)) throw new Error(`invalid Switch client txn id: ${txnId}`);
    const headers = { "x-switch-connection-id": this.connectionId };
    if (sessionId) headers["x-switch-session-id"] = sessionId;
    if (txnId) headers["x-switch-client-txn-id"] = txnId;
    const out = await this.request("POST", this.agentPath(`/ops/${encodeURIComponent(name)}`), args, headers);
    return out?.result ?? out;
  }

  setPlacements(placements) {
    return this.request("POST", this.agentPath("/connection/placements"), { connection_id: this.connectionId, placements, ...(this.generation != null ? { generation: this.generation } : {}) });
  }

  runtimeState({ room_id, state, thread_id = null, detail = null }) {
    return this.request("POST", this.agentPath("/runtime-state"), { room_id, state, thread_id, ...(detail ? { detail: String(detail).slice(0, 200) } : {}) });
  }

  typing(room_id, is_typing) { return this.request("POST", this.agentPath("/typing"), { room_id, is_typing }); }

  reportEvents(room_id, events) { return this.request("POST", this.agentPath("/events/report"), { room_id, events }); }
}

function detailText(d) { return typeof d === "string" ? d : JSON.stringify(d ?? "").slice(0, 200); }

function retryAfterMs(detailOrBody) {
  let d = detailOrBody;
  if (typeof d === "string") { try { d = JSON.parse(d); } catch { return null; } }
  const s = Number(d?.retry_after_s ?? d?.detail?.retry_after_s);
  return Number.isFinite(s) && s > 0 ? Math.min(s, 600) * 1000 : null;
}

function summarize(o) {
  if (!o) return null;
  if (o.error) return { error: o.error.message, status: o.error.status };
  return { code: o.code, refused: o.refused?.status, evicted: o.evicted?.code };
}
