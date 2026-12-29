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
  endpoint_refused: "is not in the authorised inference network", unauthorized: "refused: the AI gateway does not know this runner",
};

export class InferenceError extends ProviderError {
  constructor(code, label, { status, detail } = {}) {
    super(`Self-hosted AI: "${label}" ${TEXT[code] || "failed"}${detail ? ` (${detail})` : ""}`, { status, retryable: false });
    this.code = code;
    this.unavailable = UNAVAILABLE.has(code);
  }
}

/** One request to a server through the gateway. Returns { status, json, headers }. */
export function createGatewayClient({ url, token }) {
  const base = new URL(url);
  if (base.protocol !== "http:") throw new Error("AI_OS_INFERENCE_GATEWAY_URL must be http:// on the private Docker network");
  return {
    request(server, method, path, { body, signal, apiKey } = {}) {
      const data = body === undefined ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
      const timeoutMs = (server.request_timeout_seconds || 300) * 1000;
      return new Promise((resolve, reject) => {
        // node:http, not fetch: fetch gives up after 5 minutes without headers.
        const req = http.request({ host: base.hostname, port: base.port || 80, method, path, agent: false, headers: {
          authorization: `Bearer ${token}`, "x-tw-endpoint": server.endpoint_url, "x-tw-limit": String(server.max_concurrency || 1),
          "x-tw-timeout-ms": String(timeoutMs),
          ...(apiKey ? { "x-tw-upstream-authorization": `Bearer ${apiKey}` } : {}),
          ...(data ? { "content-type": "application/json", "content-length": data.length } : {}),
        } }, (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("error", () => reject(new InferenceError("gateway_offline", server.label)));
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
      out.push({ role: "assistant", content: e.text || "", ...(e.tool_calls?.length ? { tool_calls: e.tool_calls.map((c) => ({ id: c.id, function: { name: c.name, arguments: c.input || {} } })) } : {}) });
    } else if (e.role === "tool") {
      for (const r of e.results) out.push({ role: "tool", tool_name: r.name, tool_call_id: r.id, content: r.is_error ? `ERROR: ${r.content}` : String(r.content) });
      if (e.note) out.push({ role: "user", content: e.note });
    }
  }
  return out;
}

// Deliberately high (Hindi needs more tokens per letter than English): it is
// better to refuse than to let the server silently drop the start of a prompt.
export function estimateTokens(messages, tools = []) {
  const s = JSON.stringify(messages.map(({ images, ...m }) => m)) + (tools.length ? JSON.stringify(tools) : "");
  let wide = 0;
  for (const ch of s) if (ch.charCodeAt(0) > 127) wide += 1;
  const images = messages.reduce((n, m) => n + (m.images?.length || 0), 0);
  return Math.ceil((s.length - wide) / 3.2 + wide * 1.2) + images * 1200;
}

const nsToMs = (n) => (Number(n) > 0 ? Math.round(Number(n) / 1e6) : 0);

const JSON_ONLY = "Your answer must be only JSON in the required format, with no other text.";

async function ollamaTurn(client, server, { model, caps, system, transcript, tools, maxTokens, signal, apiKey, schema, thinking }) {
  const enableThink = thinking === true;
  let sys = system;
  if (caps.thinking && !enableThink) {
    sys = `${system}\n\nReply directly. Do not use extended internal reasoning or thinking blocks.`;
  }
  // Small models start reasoning about the format unless they are told of it.
  const messages = toOllamaMessages(schema ? `${sys}\n\n${JSON_ONLY}` : sys, transcript);
  const defs = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  const ctx = Math.min(server.context_tokens || 8192, caps.context || Infinity);
  const need = estimateTokens(messages, defs);
  const hasImages = messages.some((m) => m.images?.length);
  const toolHeavy = defs.length > 0 || hasImages;
  const baseOut = Math.max(512, Math.floor(ctx / 4));
  const room = Math.max(512, ctx - need - 64);
  const boostOut = toolHeavy && caps.thinking && !enableThink
    ? Math.min(room, hasImages ? 4096 : 3072)
    : baseOut;
  const out = Math.min(maxTokens, Math.max(baseOut, boostOut), room);
  if (need + out > ctx) throw new InferenceError("too_long", server.label, { detail: `this task needs about ${need} tokens, but the server is set to ${ctx} with ${out} kept for the answer. Give the employee fewer tools or shorter instructions, or raise the context size` });
  const r = await client.request(server, "POST", "/api/chat", { signal, apiKey, body: {
    model, messages, stream: false, truncate: false,
    ...(defs.length ? { tools: defs } : {}), ...(schema ? { format: schema } : {}),
    // Ollama defaults to thinking on some models unless think is explicitly false.
    ...(caps.thinking ? { think: enableThink } : {}),
    options: { num_ctx: ctx, num_predict: out, temperature: 0.2 },
  } });
  if (r.status !== 200 || !r.json?.message) {
    const why = typeof r.json?.error === "string" ? r.json.error : "";
    throw new InferenceError("bad_reply", server.label, { status: r.status, detail: r.status === 404 ? `model ${model} is not installed` : `HTTP ${r.status}${why ? `: ${why.slice(0, 200)}` : ""}` });
  }
  const j = r.json;
  // Some models think even when told not to, and can use up the whole answer.
  if (j.done_reason === "length" && !String(j.message.content || "").trim() && !j.message.tool_calls?.length && j.message.thinking) {
    throw new InferenceError("thought_too_long", server.label, { detail: `${model} spent its whole answer limit of ${out} tokens thinking. Use an "instruct" model for this employee, or ask for something shorter` });
  }
  const genMs = nsToMs(j.eval_duration);
  return {
    text: String(j.message.content || "").trim(),
    toolCalls: (j.message.tool_calls || []).map((c) => {
      let input = c.function?.arguments ?? {};
      if (typeof input === "string") { try { input = JSON.parse(input); } catch { input = { __invalid_json: input }; } }
      return { id: c.id || `call_${crypto.randomUUID().slice(0, 12)}`, name: String(c.function?.name || ""), input };
    }),
    stop: j.done_reason === "length" ? "max_tokens" : j.message.tool_calls?.length ? "tool_use" : "end",
    model: j.model || model,
    usage: { input_tokens: j.prompt_eval_count || 0, output_tokens: j.eval_count || 0, cache_read_tokens: 0 },
    metrics: {
      queue_ms: Number(r.headers["x-tw-queue-ms"]) || 0, duration_ms: Number(r.headers["x-tw-duration-ms"]) || nsToMs(j.total_duration), load_ms: nsToMs(j.load_duration),
      first_token_ms: nsToMs(j.load_duration) + nsToMs(j.prompt_eval_duration),
      tokens_per_second: genMs > 0 ? Math.round((j.eval_count / (genMs / 1000)) * 10) / 10 : null,
    },
  };
}

async function openAiTurn(client, server, { model, system, transcript, tools, maxTokens, signal, apiKey, schema }) {
  let headers = {};
  const adapter = createOpenAIAdapter({
    apiKey: "sent-by-the-gateway", baseUrl: "http://gateway/v1",
    // The adapter's request, carried by the gateway client instead of fetch.
    fetchImpl: async (url, init) => {
      const r = await client.request(server, init.method, new URL(url).pathname, { body: init.body, signal: init.signal, apiKey });
      headers = r.headers;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.json || {} };
    },
  });
  const ctx = server.context_tokens || 8192;
  try {
    const res = await adapter.complete({ model, system, transcript, tools, signal, maxTokens: Math.min(maxTokens, Math.max(512, Math.floor(ctx / 4))), responseSchema: schema });
    const ms = Number(headers["x-tw-duration-ms"]) || 0;
    return { ...res, metrics: { queue_ms: Number(headers["x-tw-queue-ms"]) || 0, duration_ms: ms, load_ms: 0, first_token_ms: null, tokens_per_second: ms > 0 ? Math.round((res.usage.output_tokens / (ms / 1000)) * 10) / 10 : null } };
  } catch (err) {
    if (err instanceof InferenceError || signal?.aborted) throw err;
    throw new InferenceError("bad_reply", server.label, { status: err.status, detail: String(err.message).replace(/^OpenAI /, "").slice(0, 200) });
  }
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
      try { return await turn(client, server, { ...req, tools, caps, ...over }); } catch (err) {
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
