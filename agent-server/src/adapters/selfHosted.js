// Self-hosted inference servers (Ollama, vLLM and other OpenAI-compatible
// servers), always through the private AI gateway. This file cannot reach any
// other address: it only knows the gateway's own URL, and the gateway accepts
// only servers in the authorised private network.
//
// Ollama uses its native chat API, because that is where the context size,
// thinking switch, answer schema and timings are. Everything else reuses the
// existing OpenAI adapter.
import http from "node:http";
import crypto from "node:crypto";
import { ProviderError } from "./transcript.js";
import { createOpenAIAdapter } from "./openai.js";

export const UNAVAILABLE = new Set(["server_offline", "server_lost", "queue_full", "queue_timeout", "gateway_offline"]);

const TEXT = {
  server_offline: "is offline", server_lost: "stopped answering", server_timeout: "did not finish in time",
  queue_full: "has too many requests waiting", queue_timeout: "stayed busy for too long", gateway_offline: "cannot be reached: the private AI gateway is down",
  model_loop: "is repeating itself without end", bad_call: "wrote a tool call that cannot be read", too_large: "was not asked: the request is larger than the memory of the AI gateway", no_memory: "does not have enough free memory for this model",
  endpoint_refused: "is not in the authorised inference network", unauthorized: "refused: the AI gateway does not know this runner",
};

export class InferenceError extends ProviderError {
  constructor(code, label, { status, detail } = {}) {
    super(`Self-hosted AI: "${label}" ${TEXT[code] || "failed"}${detail ? ` (${detail})` : ""}`, { status, retryable: false });
    this.code = code;
    this.unavailable = UNAVAILABLE.has(code);
    this.kind = KIND[code] || "model";
  }
}

// What went wrong, in one word (logged with the task, so a dead line is never mistaken for a bad model).
const KIND = {
  queue_full: "queue", queue_timeout: "queue",
  server_offline: "network", server_lost: "network", gateway_offline: "network",
  server_timeout: "gateway_limit", too_large: "gateway_limit", endpoint_refused: "setup", unauthorized: "setup",
  too_long: "context_full", thought_too_long: "context_full", no_memory: "memory", model_loop: "model", bad_call: "model", bad_reply: "model",
};
// An answer, and its wait in the queue, may take as long as they take: the gateway then makes no timer at all.
export const NO_LIMIT = "none";

/** One request to a server through the gateway. Returns { status, json, headers }. */
export function createGatewayClient({ url, token }) {
  const base = new URL(url);
  if (base.protocol !== "http:") throw new Error("AI_OS_INFERENCE_GATEWAY_URL must be http:// on the private Docker network");
  return {
    request(server, method, path, { body, signal, apiKey, noLimit = false, onData, id } = {}) {
      const data = body === undefined ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
      // The server's time limit is for short questions (is it there, which models). An answer has none.
      const timeout = noLimit ? NO_LIMIT : String((server.request_timeout_seconds || 300) * 1000);
      return new Promise((resolve, reject) => {
        // node:http, not fetch: fetch gives up after 5 minutes without headers.
        const req = http.request({ host: base.hostname, port: base.port || 80, method, path, agent: false, headers: {
          authorization: `Bearer ${token}`, "x-tw-endpoint": server.endpoint_url, "x-tw-limit": String(server.max_concurrency || 1),
          "x-tw-timeout-ms": timeout, ...(noLimit ? { "x-tw-queue-timeout-ms": NO_LIMIT } : {}),
          ...(id ? { "x-tw-request-id": id } : {}),
          ...(apiKey ? { "x-tw-upstream-authorization": `Bearer ${apiKey}` } : {}),
          ...(data ? { "content-type": "application/json", "content-length": data.length } : {}),
        } }, (res) => {
          const chunks = [];
          res.on("data", (c) => { chunks.push(c); onData?.(c); });
          res.on("error", () => reject(signal?.aborted ? signal.reason : new InferenceError("server_lost", server.label)));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json = null;
            try { json = text ? JSON.parse(text) : {}; } catch { /* reported below */ }
            const code = json?.error?.code;
            if (TEXT[code]) return reject(new InferenceError(code, server.label, { status: res.statusCode }));
            resolve({ status: res.statusCode, json, text, headers: res.headers });
          });
        });
        req.on("error", (err) => reject(signal?.aborted ? signal.reason || err : new InferenceError("gateway_offline", server.label)));
        signal?.addEventListener("abort", () => req.destroy(signal.reason instanceof Error ? signal.reason : new Error("aborted")), { once: true });
        if (signal?.aborted) return req.destroy(new Error("aborted"));
        req.end(data || undefined);
      });
    },
  };
}

// ── Discovery ────────────────────────────────────────────────────────────────

/** Installed models and what each can do: { version, models: { name: { tools, vision, thinking, context, size } } }. */
export async function discover(client, server, { apiKey, signal } = {}) {
  const get = async (method, path, body) => {
    const r = await client.request(server, method, path, { body, apiKey, signal });
    if (r.status !== 200 || !r.json) throw new InferenceError("bad_reply", server.label, { status: r.status, detail: `HTTP ${r.status} from ${path}` });
    return r.json;
  };
  const models = {};
  if (server.server_kind === "ollama") {
    const { version } = await get("GET", "/api/version");
    for (const m of (await get("GET", "/api/tags")).models || []) {
      // Cloud models run on Ollama's servers, not on this PC: never offered.
      if (m.remote_host || m.remote_model || /[:-]cloud$/.test(m.name)) continue;
      const show = await get("POST", "/api/show", { model: m.name });
      const caps = Array.isArray(show.capabilities) ? show.capabilities : ["completion"];
      const ctx = Object.entries(show.model_info || {}).find(([k]) => k.endsWith(".context_length"))?.[1];
      models[m.name] = { chat: caps.includes("completion"), tools: caps.includes("tools"), vision: caps.includes("vision"), thinking: caps.includes("thinking"),
        context: Number(ctx) || null, size: m.size || null, family: m.details?.family || null, params: m.details?.parameter_size || null, quant: m.details?.quantization_level || null };
    }
    return { version: String(version || ""), models };
  }
  for (const m of (await get("GET", "/v1/models")).data || []) {
    // These servers do not say what a model can do; the server record does.
    const set = server.server_info?.capabilities || {};
    models[m.id] = { chat: true, tools: set.tools !== false, vision: set.vision === true, thinking: false, context: Number(m.max_model_len) || null };
  }
  return { version: "", models };
}

// ── Structured output ────────────────────────────────────────────────────────

/** Checks a value against the common JSON Schema keywords. Returns the first problem or null. */
export function schemaProblem(schema, value, path = "answer") {
  if (!schema || typeof schema !== "object") return null;
  const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
  const actual = typeOf(value);
  const types = [].concat(schema.type || []);
  if (types.length && !types.includes(actual) && !(actual === "integer" && types.includes("number"))) return `${path} must be ${types.join(" or ")}`;
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) return `${path} must be one of ${schema.enum.join(", ")}`;
  if (typeof value === "string" && schema.pattern && !new RegExp(schema.pattern).test(value)) return `${path} has the wrong format`;
  if (typeof value === "number" && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) return `${path} is out of range`;
  if (actual === "object") {
    for (const k of schema.required || []) if (!(k in value)) return `${path}.${k} is missing`;
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties?.[k]) { const p = schemaProblem(schema.properties[k], v, `${path}.${k}`); if (p) return p; }
      else if (schema.additionalProperties === false) return `${path}.${k} is not expected`;
    }
  }
  if (actual === "array" && schema.items) for (let i = 0; i < value.length; i++) { const p = schemaProblem(schema.items, value[i], `${path}[${i}]`); if (p) return p; }
  return null;
}

export function answerProblem(schema, text) {
  let v;
  try { v = JSON.parse(text); } catch { return "the answer is not JSON"; }
  return schemaProblem(schema, v);
}

// ── Chat ─────────────────────────────────────────────────────────────────────

export function toOllamaMessages(system, transcript) {
  const out = [{ role: "system", content: system }];
  for (const e of transcript) {
    if (e.role === "user") out.push({ role: "user", content: e.text, ...(e.images?.length ? { images: e.images.map((i) => i.data) } : {}) });
    else if (e.role === "assistant") {
      // Between tool calls these models build on their own earlier thinking; without it they forget their plan.
      out.push({ role: "assistant", content: e.text || "", ...(e.raw?.ollama_thinking ? { thinking: e.raw.ollama_thinking } : {}), ...(e.tool_calls?.length ? { tool_calls: e.tool_calls.map((c) => ({ id: c.id, function: { name: c.name, arguments: c.input || {} } })) } : {}) });
    } else if (e.role === "tool") {
      for (const r of e.results) out.push({ role: "tool", tool_name: r.name, tool_call_id: r.id, content: r.is_error ? `ERROR: ${r.content}` : String(r.content) });
      if (e.note) out.push({ role: "user", content: e.note });
    }
  }
  return out;
}

// Deliberately high (Hindi needs more tokens per letter than English). It only chooses the first context size; whether a
// text really fits is decided by the server, which counts exactly and is told never to cut.
export function estimateTokens(messages, tools = []) {
  const s = JSON.stringify(messages.map(({ images, ...m }) => m)) + (tools.length ? JSON.stringify(tools) : "");
  let wide = 0;
  for (const ch of s) if (ch.charCodeAt(0) > 127) wide += 1;
  const images = messages.reduce((n, m) => n + (m.images?.length || 0), 0);
  return Math.ceil((s.length - wide) / 3.2 + wide * 1.2) + images * 1200;
}

const nsToMs = (n) => (Number(n) > 0 ? Math.round(Number(n) / 1e6) : 0);

const JSON_ONLY = "Your answer must be only JSON in the required format, with no other text.";

// ── Context size ─────────────────────────────────────────────────────────────
// The limit is the model's own. Within it a task gets the smallest step that holds its text and leaves room to answer:
// reserving 262,144 tokens for a short task would push the model out of the graphics card for nothing. The size only
// ever grows during a task, because every change makes the server load the model again. What does not fit in the
// graphics memory goes to system RAM and CPU by itself (Ollama decides; nothing here limits it).
const FIRST_STEP = 8192;
const short = new Map(); // "server|model" → { tokens, at }: the size for which the server had no memory
const MEMORY_AGAIN_MS = 60 * 60_000; // memory can be free again later
export const forgetMemory = () => short.clear();
export function modelLimit(server, model, caps = {}) {
  const m = short.get(`${server.id}|${model}`);
  const memory = m && Date.now() - m.at < MEMORY_AGAIN_MS ? m.tokens : Infinity;
  const own = caps.context || server.context_tokens || FIRST_STEP;
  return Math.min(own, memory, server.context_auto === false ? server.context_tokens || Infinity : Infinity);
}
export function contextFor(server, model, caps, need, held = 0) {
  const most = modelLimit(server, model, caps);
  if (server.context_auto === false) return most;
  let c = FIRST_STEP;
  // Small steps: context that is not needed pushes the model out of the graphics card and makes every answer slower.
  while (c < need + Math.max(4096, need / 4)) c += c < 32768 ? 8192 : 16384;
  return Math.min(most, Math.max(c, held));
}

const TOO_LONG = /exceeds? (the )?(available |maximum |model'?s )?context|context (length|window|size)|prompt is too long|input length/i;
const BAD_CALL = /error parsing tool call|failed to parse (tool|function) call/i;
const NO_MEMORY = /more system memory|out of memory|(unable|failed) to allocate|insufficient memory|not enough memory/i;

// ── Watching a running answer ────────────────────────────────────────────────
// No clock ends an answer. While it runs the server is asked every half minute whether it is there; only when it is
// gone for good, or the model writes the same thing for ever, is the answer given up.
const PROBE_MS = 30_000;
const LOST_AFTER = 4; // questions in a row without a reply, and nothing written meanwhile
const running = new Map(); // server id → answers this runner is waiting for

/** True when a text ends in one piece repeated over and over: at least 20 times and 4,000 characters. */
export function endless(text) {
  if (text.length < 4000) return false;
  const mark = text.slice(-64);
  const before = text.lastIndexOf(mark, text.length - 65);
  const p = before < 0 ? 0 : text.length - 64 - before;
  // A repeated piece shorter than the mark overlaps itself: the smallest shift that still fits is its length.
  let unit = p;
  for (let q = 1; q < 64; q++) if (mark.slice(q) === mark.slice(0, -q)) { unit = q; break; }
  const span = unit ? Math.max(4000, unit * 20) : 0;
  if (!span || text.length < span) return false;
  const tail = text.slice(-span);
  return tail.slice(unit) === tail.slice(0, -unit);
}

async function watched(client, server, { signal, apiKey, onState, probeMs = PROBE_MS }, send) {
  const ctl = new AbortController();
  const stop = () => ctl.abort(signal.reason);
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
  const waiting = running.get(server.id) || 0;
  running.set(server.id, waiting + 1);
  const began = Date.now();
  const id = crypto.randomUUID();
  let letters = 0; let misses = 0; let asking = false;
  const tell = (phase) => onState?.({ phase, ms: Date.now() - began, letters, misses });
  tell(waiting >= (server.max_concurrency || 1) ? "queued" : "reading");
  const timer = setInterval(async () => {
    if (asking) return;
    asking = true;
    const had = letters;
    try {
      const seen = await client.request(server, "GET", server.server_kind === "ollama" ? "/api/version" : "/v1/models", { apiKey, id, signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(probeMs)]) });
      misses = 0;
      // The gateway knows best: the other CRM's requests wait in the same queue.
      const state = seen.headers?.["x-tw-request-state"];
      tell(letters ? "writing" : state ? (state === "queued" ? "queued" : "reading") : (running.get(server.id) || 0) > (server.max_concurrency || 1) ? "queued" : "reading");
    } catch {
      if (ctl.signal.aborted) return;
      misses = letters > had ? 0 : misses + 1;
      if (misses) tell("disconnected");
      if (misses >= LOST_AFTER) ctl.abort(new InferenceError("server_lost", server.label));
    } finally { asking = false; }
  }, probeMs);
  timer.unref?.();
  try {
    return await send({ id, signal: ctl.signal, give: (err) => ctl.abort(err), wrote: (n) => { const first = !letters; letters += n; misses = 0; if (first) tell("writing"); } });
  } catch (err) {
    if (ctl.signal.aborted && ctl.signal.reason) throw ctl.signal.reason;
    throw err;
  } finally {
    clearInterval(timer);
    signal?.removeEventListener("abort", stop);
    const left = (running.get(server.id) || 1) - 1;
    if (left > 0) running.set(server.id, left); else running.delete(server.id);
  }
}

/** Ollama's stream (one JSON object per line) as the one reply it would have sent without streaming. */
export function foldStream(text) {
  let out = null; let content = ""; let thinking = ""; const calls = [];
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (j.error) return { error: j.error };
    content += j.message?.content || ""; thinking += j.message?.thinking || "";
    calls.push(...(j.message?.tool_calls || []));
    out = { ...out, ...j };
  }
  return out && { ...out, message: { role: "assistant", content, ...(thinking ? { thinking } : {}), ...(calls.length ? { tool_calls: calls } : {}) } };
}

async function ollamaTurn(client, server, { model, caps, system, transcript, tools, maxTokens, signal, apiKey, schema, thinking, context, tokenRatio, onState, probeMs }) {
  const enableThink = thinking === true;
  let sys = system;
  if (caps.thinking && !enableThink) {
    sys = `${system}\n\nReply directly. Do not use extended internal reasoning or thinking blocks.`;
  }
  // Small models start reasoning about the format unless they are told of it.
  const messages = toOllamaMessages(schema ? `${sys}\n\n${JSON_ONLY}` : sys, transcript);
  const defs = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  const guess = estimateTokens(messages, defs);
  const need = Math.ceil(guess * (tokenRatio || 1)); // what this task's texts really counted, once known
  const full = (code, detail) => new InferenceError(code, server.label, { detail });
  let held = context || 0;
  for (;;) {
    const most = modelLimit(server, model, caps);
    const ctx = contextFor(server, model, caps, need, held);
    const tooLong = () => full("too_long", `this task needs about ${need} tokens and ${model} can hold ${most}`);
    // Clearly too much (the guess is on the high side, up to twice): do not make the server load the model for nothing.
    if (need * 0.5 > most) throw tooLong();
    let text = ""; let looked = 0; let rest = "";
    const r = await watched(client, server, { signal, apiKey, onState, probeMs }, ({ id, signal: s, give, wrote }) => client.request(server, "POST", "/api/chat", { id, signal: s, apiKey, noLimit: true,
      onData: (chunk) => {
        const lines = (rest + chunk.toString("utf8")).split("\n"); rest = lines.pop();
        for (const l of lines) { try { const m = JSON.parse(l).message || {}; text += (m.thinking || "") + (m.content || ""); } catch { /* checked at the end */ } }
        wrote(chunk.length);
        if (text.length - looked > 2000) { looked = text.length; if (endless(text.slice(-40_000))) give(full("model_loop", `${model} wrote the same words again and again`)); }
      },
      body: {
        // truncate and shift off: the server may never cut the start of a text by itself. It says so instead.
        model, messages, stream: true, truncate: false, shift: false,
        ...(defs.length ? { tools: defs } : {}), ...(schema ? { format: schema } : {}),
        // Ollama defaults to thinking on some models unless think is explicitly false.
        ...(caps.thinking ? { think: enableThink } : {}),
        // num_predict -1: the answer may use all the room there is.
        options: { num_ctx: ctx, num_predict: maxTokens || -1, temperature: 0.2 },
      } }));
    const j = r.json?.message || r.json?.error ? r.json : foldStream(r.text);
    const problem = typeof j?.error === "string" ? j.error : j?.error?.message || "";
    if (r.status !== 200 || !j?.message || problem) {
      if (TEXT[j?.error?.code]) throw new InferenceError(j.error.code, server.label, { status: r.status });
      if (NO_MEMORY.test(problem)) {
        if (ctx <= FIRST_STEP) throw full("no_memory", problem.slice(0, 200));
        short.set(`${server.id}|${model}`, { tokens: Math.max(FIRST_STEP, Math.floor(ctx / 2)), at: Date.now() });
        held = 0;
        continue;
      }
      if (BAD_CALL.test(problem)) throw full("bad_call", problem.slice(0, 200));
      if (TOO_LONG.test(problem)) { if (ctx < most) { held = ctx * 2; continue; } throw tooLong(); }
      throw new InferenceError("bad_reply", server.label, { status: r.status, detail: r.status === 404 ? `model ${model} is not installed` : `HTTP ${r.status}${problem ? `: ${problem.slice(0, 200)}` : ""}` });
    }
    if (j.done === false) throw new InferenceError("server_lost", server.label); // the stream broke off
    // The context was full before the answer ended: more room, or say so. Half an answer is never used.
    if (j.done_reason === "length" && !maxTokens) {
      if (ctx < most) { held = ctx * 2; continue; }
      if (!String(j.message.content || "").trim() && !j.message.tool_calls?.length && j.message.thinking) throw full("thought_too_long", `${model} filled its whole context of ${ctx} tokens with thinking. Use an "instruct" model for this employee`);
      throw tooLong();
    }
    const genMs = nsToMs(j.eval_duration);
    return {
      text: String(j.message.content || "").trim(),
      toolCalls: (j.message.tool_calls || []).map((c) => {
        let input = c.function?.arguments ?? {};
        if (typeof input === "string") { try { input = JSON.parse(input); } catch { input = { __invalid_json: input }; } }
        return { id: c.id || `call_${crypto.randomUUID().slice(0, 12)}`, name: String(c.function?.name || ""), input };
      }),
      ...(enableThink && j.message.thinking ? { raw: { ollama_thinking: String(j.message.thinking) } } : {}),
      stop: j.done_reason === "length" ? "max_tokens" : j.message.tool_calls?.length ? "tool_use" : "end",
      model: j.model || model,
      context: ctx, tokenRatio: j.prompt_eval_count > 1000 ? Math.min(1.5, Math.max(0.3, (j.prompt_eval_count / guess) * 1.03)) : undefined,
      usage: { input_tokens: j.prompt_eval_count || 0, output_tokens: j.eval_count || 0, cache_read_tokens: 0 },
      metrics: {
        queue_ms: Number(r.headers["x-tw-queue-ms"]) || 0, duration_ms: Number(r.headers["x-tw-duration-ms"]) || nsToMs(j.total_duration), load_ms: nsToMs(j.load_duration),
        first_token_ms: nsToMs(j.load_duration) + nsToMs(j.prompt_eval_duration),
        tokens_per_second: genMs > 0 ? Math.round((j.eval_count / (genMs / 1000)) * 10) / 10 : null,
      },
    };
  }
}

async function openAiTurn(client, server, { model, system, transcript, tools, maxTokens, signal, apiKey, schema, caps, onState, probeMs }) {
  let headers = {};
  const adapter = createOpenAIAdapter({
    apiKey: "sent-by-the-gateway", baseUrl: "http://gateway/v1",
    // The adapter's request, carried by the gateway client instead of fetch.
    fetchImpl: async (url, init) => {
      const r = await watched(client, server, { signal: init.signal, apiKey, onState, probeMs }, ({ id, signal: s, wrote }) => client.request(server, init.method, new URL(url).pathname, { id, body: init.body, signal: s, apiKey, noLimit: true, onData: (c) => wrote(c.length) }));
      headers = r.headers;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.json || {} };
    },
  });
  const full = () => new InferenceError("too_long", server.label, { detail: `this task does not fit in the ${caps.context || server.context_tokens} tokens ${model} can hold` });
  try {
    const res = await adapter.complete({ model, system, transcript, tools, signal, maxTokens: maxTokens || null, responseSchema: schema });
    if (res.stop === "max_tokens" && !maxTokens) throw full();
    const ms = Number(headers["x-tw-duration-ms"]) || 0;
    return { ...res, metrics: { queue_ms: Number(headers["x-tw-queue-ms"]) || 0, duration_ms: ms, load_ms: 0, first_token_ms: null, tokens_per_second: ms > 0 ? Math.round((res.usage.output_tokens / (ms / 1000)) * 10) / 10 : null } };
  } catch (err) {
    if (err instanceof InferenceError || signal?.aborted) throw err;
    if (err.status === 400 && TOO_LONG.test(err.message)) throw full();
    throw new InferenceError("bad_reply", server.label, { status: err.status, detail: String(err.message).replace(/^OpenAI /, "").slice(0, 200) });
  }
}

// Small models copy the whole snapshot line ("[0-30] tab Service Request") where a browser tool wants only its ref (0-30).
// Only the way it is written is corrected: the number stays the one the model chose, and every check of the tool still follows.
const plainRef = (v) => (typeof v === "string" && /^\s*(?:ref\s*[=:]\s*)?\[?\s*(\d+-\d+)(?:\s*\]|\s|$)/i.exec(v)?.[1]) || v;
export function plainRefs(call) {
  const i = call.input;
  if (!call.name.startsWith("browser_") || !i || typeof i !== "object") return call;
  const input = { ...i };
  if ("ref" in i) input.ref = plainRef(i.ref);
  if (Array.isArray(i.fields)) input.fields = i.fields.map((f) => (f && typeof f === "object" && "ref" in f ? { ...f, ref: plainRef(f.ref) } : f));
  return { ...call, input };
}

/** One model turn on a server, with capability checks, retry and answer checking. */
export async function runTurn(client, server, req, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const { model, tools = [], transcript, schema } = req;
  if (!model) throw new ProviderError(`Choose a model for this employee: "${server.label}" has no default model.`);
  const caps = server.server_info?.models?.[model];
  if (!caps) throw new ProviderError(`Model "${model}" is not installed on "${server.label}". Press Check in AI Providers to refresh its list.`);
  if (caps.chat === false) throw new ProviderError(`Model "${model}" cannot chat.`);
  if (tools.length && !caps.tools) throw new ProviderError(`Model "${model}" cannot use tools, but this employee has tools. Choose another model or remove its tools.`);
  if (transcript.some((e) => e.images?.length) && !caps.vision) throw new ProviderError(`Model "${model}" cannot read pictures. Choose a vision model.`);
  const turn = server.server_kind === "ollama" ? ollamaTurn : openAiTurn;
  const call = async (over = {}) => {
    for (let attempt = 0; ; attempt++) {
      try { const r = await turn(client, server, { ...req, tools, caps, ...over }); return { ...r, toolCalls: r.toolCalls.map(plainRefs) }; } catch (err) {
        // A model turn changes nothing, so a lost one may be repeated. A slow one is not: that would double the load.
        const again = ["server_offline", "server_lost"].includes(err.code) || err.status >= 500 && err.code === "bad_reply";
        if (!again || attempt >= (server.max_retries ?? 1) || req.signal?.aborted) throw err;
        await sleep(2000 * (attempt + 1));
      }
    }
  };
  // With tools, a schema would also force the tool calls into its shape, so it
  // is applied to the final answer only.
  let res = await call({ schema: tools.length ? undefined : schema });
  if (!schema || res.toolCalls.length || !answerProblem(schema, res.text)) return res;
  const first = res;
  res = await call({ schema, tools: [], transcript: [...transcript, { role: "assistant", text: first.text || "(empty)" }, { role: "user", text: "Give your final answer again, only as JSON in the required format." }] });
  res.usage = { ...res.usage, input_tokens: res.usage.input_tokens + first.usage.input_tokens, output_tokens: res.usage.output_tokens + first.usage.output_tokens };
  res.metrics = { ...res.metrics, duration_ms: (res.metrics.duration_ms || 0) + (first.metrics.duration_ms || 0), queue_ms: (res.metrics.queue_ms || 0) + (first.metrics.queue_ms || 0) };
  const problem = answerProblem(schema, res.text);
  if (problem) throw new ProviderError(`The local model did not answer in the required format: ${problem}.`);
  return res;
}
