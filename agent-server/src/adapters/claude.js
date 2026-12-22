// Claude adapter (Anthropic SDK, Messages API manual tool loop — the loop
// lives in harness.js so approvals can pause it between turns).
import Anthropic from "@anthropic-ai/sdk";
import { ProviderError } from "./transcript.js";

// Models with server-side refusal fallbacks ("default" routes by refusal category).
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-fable-5-1", "claude-opus-5"]);

export function toClaudeMessages(transcript) {
  const out = [];
  for (const e of transcript) {
    if (e.role === "user") out.push({ role: "user", content: e.text });
    else if (e.role === "assistant") {
      if (e.raw?.provider === "claude") out.push({ role: "assistant", content: e.raw.content });
      else {
        const content = [];
        if (e.text) content.push({ type: "text", text: e.text });
        for (const c of e.tool_calls || []) content.push({ type: "tool_use", id: c.id, name: c.name, input: c.input || {} });
        out.push({ role: "assistant", content: content.length ? content : [{ type: "text", text: "(no reply)" }] });
      }
    } else if (e.role === "tool") {
      const content = e.results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.content, is_error: !!r.is_error }));
      if (e.note) content.push({ type: "text", text: e.note });
      out.push({ role: "user", content });
    }
  }
  return out;
}

export function createClaudeAdapter({ apiKey, client } = {}) {
  let anthropic = client;
  return {
    name: "claude",
    async complete({ model, system, transcript, tools, maxTokens = 16000, effort = "high", signal }) {
      if (!anthropic) {
        if (!apiKey) throw new ProviderError("This Claude account has no API key");
        anthropic = new Anthropic({ apiKey, maxRetries: 2 });
      }
      const params = {
        model,
        max_tokens: maxTokens,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: toClaudeMessages(transcript),
        output_config: { effort },
      };
      if (tools.length) params.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
      if (FALLBACK_MODELS.has(model)) {
        params.betas = ["server-side-fallback-2026-07-01"];
        params.fallbacks = "default";
      }
      let res;
      try {
        res = await anthropic.beta.messages.create(params, { signal });
      } catch (err) {
        if (err instanceof Anthropic.RateLimitError || err instanceof Anthropic.InternalServerError || err instanceof Anthropic.APIConnectionError) {
          throw new ProviderError(`Claude: ${err.message}`, { retryable: true, status: err.status });
        }
        if (err instanceof Anthropic.APIError) throw new ProviderError(`Claude API error ${err.status}: ${err.message}`, { status: err.status });
        throw err;
      }
      if (res.stop_reason === "refusal") {
        const cat = res.stop_details?.category ? ` (${res.stop_details.category})` : "";
        throw new ProviderError(`Claude declined this request${cat}.`);
      }
      const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      const toolCalls = res.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input || {} }));
      return {
        text,
        toolCalls,
        raw: { provider: "claude", content: res.content },
        stop: res.stop_reason === "max_tokens" ? "max_tokens" : toolCalls.length ? "tool_use" : "end",
        model: res.model || model,
        usage: {
          input_tokens: (res.usage?.input_tokens || 0) + (res.usage?.cache_creation_input_tokens || 0),
          output_tokens: res.usage?.output_tokens || 0,
          cache_read_tokens: res.usage?.cache_read_input_tokens || 0,
        },
      };
    },
  };
}
