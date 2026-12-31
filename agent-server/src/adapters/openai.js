// Codex / OpenAI adapter (Chat Completions with function tools, via REST).
import { ProviderError } from "./transcript.js";

export function toOpenAIMessages(system, transcript) {
  const out = [{ role: "system", content: system }];
  for (const e of transcript) {
    if (e.role === "user") out.push({ role: "user", content: e.images?.length ? [{ type: "text", text: e.text }, ...e.images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.media_type};base64,${i.data}` } }))] : e.text });
    else if (e.role === "assistant") {
      const m = { role: "assistant", content: e.text || null };
      if (e.tool_calls?.length) m.tool_calls = e.tool_calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input || {}) } }));
      out.push(m);
    } else if (e.role === "tool") {
      for (const r of e.results) out.push({ role: "tool", tool_call_id: r.id, content: r.is_error ? `ERROR: ${r.content}` : r.content });
      if (e.note) out.push({ role: "user", content: e.note });
    }
  }
  return out;
}

// Text models an agent can run through Chat Completions with tools. Audio,
// image, embedding, moderation and similar models in the list are left out.
const NOT_TEXT = /(audio|realtime|tts|transcribe|whisper|dall-e|image|embedding|moderation|search|sora|davinci|babbage|instruct|computer-use|live)/;
export function textModels(ids) {
  return [...new Set(ids)].filter((id) => /^(gpt-|o\d|chatgpt-)/.test(id) && !NOT_TEXT.test(id)).sort();
}

export function createOpenAIAdapter({ apiKey, fetchImpl = fetch, baseUrl = "https://api.openai.com/v1" } = {}) {
  return {
    name: "openai",
    // Models this key can use, as OpenAI lists them (no tokens are spent).
    async listModels({ signal } = {}) {
      if (!apiKey) throw new ProviderError("This OpenAI account has no API key");
      const res = await fetchImpl(`${baseUrl}/models`, { method: "GET", signal, headers: { authorization: `Bearer ${apiKey}` } });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new ProviderError(`OpenAI error ${res.status}: ${json?.error?.message || "request failed"}`, { retryable: res.status === 429 || res.status >= 500, status: res.status });
      return (Array.isArray(json.data) ? json.data : []).map((m) => String(m?.id || "")).filter(Boolean);
    },
    async complete({ model, system, transcript, tools, maxTokens = 16000, signal, responseSchema }) {
      if (!apiKey) throw new ProviderError("This OpenAI account has no API key");
      const body = { model, messages: toOpenAIMessages(system, transcript), ...(maxTokens ? { max_completion_tokens: maxTokens } : {}) }; // null: no limit (our own servers)
      if (tools.length) body.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
      if (responseSchema) body.response_format = { type: "json_schema", json_schema: { name: "answer", schema: responseSchema } };
      const res = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST", signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new ProviderError(`OpenAI error ${res.status}: ${json?.error?.message || "request failed"}`, { retryable: res.status === 429 || res.status >= 500, status: res.status });
      const choice = json.choices?.[0];
      const msg = choice?.message || {};
      if (msg.refusal) throw new ProviderError(`OpenAI declined this request: ${String(msg.refusal).slice(0, 300)}`);
      if (choice?.finish_reason === "content_filter") throw new ProviderError("OpenAI withheld its answer (content filter).");
      if (!choice) throw new ProviderError("OpenAI returned no answer.");
      const toolCalls = (msg.tool_calls || []).map((c) => {
        let input = {};
        try { input = JSON.parse(c.function?.arguments || "{}"); } catch { input = { __invalid_json: c.function?.arguments }; }
        return { id: c.id, name: c.function?.name, input };
      });
      const cached = json.usage?.prompt_tokens_details?.cached_tokens || 0;
      return {
        text: (msg.content || "").trim(),
        toolCalls,
        stop: choice?.finish_reason === "length" ? "max_tokens" : toolCalls.length ? "tool_use" : "end",
        model: json.model || model,
        usage: { input_tokens: (json.usage?.prompt_tokens || 0) - cached, output_tokens: json.usage?.completion_tokens || 0, cache_read_tokens: cached },
      };
    },
  };
}
