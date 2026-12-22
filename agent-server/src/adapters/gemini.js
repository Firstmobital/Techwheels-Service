// Gemini adapter (generateContent with function declarations, via REST).
import { ProviderError } from "./transcript.js";

// Gemini accepts an OpenAPI subset: drop JSON-Schema-only keywords. Keywords
// are stripped only at schema-node level: the keys of a `properties` map are
// parameter names (a parameter may well be called "default") and are kept.
const DROP = new Set(["additionalProperties", "$schema", "default", "examples"]);
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions"]);

export function toGeminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (DROP.has(k)) continue;
    if (SCHEMA_MAPS.has(k) && v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, toGeminiSchema(sub)]));
    } else out[k] = typeof v === "object" ? toGeminiSchema(v) : v;
  }
  return out;
}

// Finish reasons that mean the answer was withheld, not completed.
const BLOCKED_FINISH = new Set(["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY", "LANGUAGE", "MALFORMED_FUNCTION_CALL", "UNEXPECTED_TOOL_CALL"]);

export function toGeminiContents(transcript) {
  const out = [];
  for (const e of transcript) {
    if (e.role === "user") out.push({ role: "user", parts: [{ text: e.text }] });
    else if (e.role === "assistant") {
      if (e.raw?.provider === "gemini") out.push({ role: "model", parts: e.raw.content });
      else {
        const parts = [];
        if (e.text) parts.push({ text: e.text });
        for (const c of e.tool_calls || []) parts.push({ functionCall: { name: c.name, args: c.input || {} } });
        out.push({ role: "model", parts: parts.length ? parts : [{ text: "(no reply)" }] });
      }
    } else if (e.role === "tool") {
      const parts = e.results.map((r) => ({ functionResponse: { name: r.name, response: r.is_error ? { error: r.content } : { content: r.content } } }));
      if (e.note) parts.push({ text: e.note });
      out.push({ role: "user", parts });
    }
  }
  return out;
}

export function createGeminiAdapter({ apiKey, fetchImpl = fetch, baseUrl = "https://generativelanguage.googleapis.com/v1beta" } = {}) {
  return {
    name: "gemini",
    async complete({ model, system, transcript, tools, maxTokens = 16000, signal }) {
      if (!apiKey) throw new ProviderError("This Gemini account has no API key");
      const body = {
        system_instruction: { parts: [{ text: system }] },
        contents: toGeminiContents(transcript),
        generationConfig: { maxOutputTokens: maxTokens },
      };
      if (tools.length) body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: toGeminiSchema(t.input_schema) })) }];
      const res = await fetchImpl(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST", signal,
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new ProviderError(`Gemini error ${res.status}: ${json?.error?.message || "request failed"}`, { retryable: res.status === 429 || res.status >= 500, status: res.status });
      const cand = json.candidates?.[0];
      if (!cand) throw new ProviderError(`Gemini returned no answer${json.promptFeedback?.blockReason ? ` (${json.promptFeedback.blockReason})` : ""}.`);
      if (BLOCKED_FINISH.has(cand.finishReason)) throw new ProviderError(`Gemini withheld its answer (${cand.finishReason}).`);
      const parts = cand.content?.parts || [];
      const toolCalls = parts.filter((p) => p.functionCall).map((p, i) => ({ id: `gem_${Date.now().toString(36)}_${i}`, name: p.functionCall.name, input: p.functionCall.args || {} }));
      const u = json.usageMetadata || {};
      const cached = u.cachedContentTokenCount || 0;
      return {
        text: parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("\n").trim(),
        toolCalls,
        raw: { provider: "gemini", content: parts },
        stop: cand.finishReason === "MAX_TOKENS" ? "max_tokens" : toolCalls.length ? "tool_use" : "end",
        model,
        usage: { input_tokens: (u.promptTokenCount || 0) - cached, output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), cache_read_tokens: cached },
      };
    },
  };
}
