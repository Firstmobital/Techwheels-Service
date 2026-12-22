// External execution engines (Switch, Cursor, custom agents) speak the
// Techwheels engine contract: docs/ai-os-platform/EXECUTION_ENGINE_CONTRACT.md.
// The CRM keeps the loop, tools, approvals and audit; the engine only produces
// the next turn. Swapping Switch out means pointing at another URL.
// Engine URLs go through the outbound SSRF guard (https only, public hosts,
// connect-time address pinning) and replies must declare the contract.
import { ProviderError } from "./transcript.js";
import { guardedFetch } from "../tools/net.js";

export const CONTRACT = "techwheels.ai-os.engine/v1";

export function createEngineAdapter({ baseUrl, token, label = "engine", fetchImpl, lookup } = {}) {
  return {
    name: label,
    async complete({ agent, model, system, transcript, tools, maxTokens = 16000, signal }) {
      if (!baseUrl) throw new ProviderError(`${label} endpoint is not configured`);
      if (!/^https:\/\//i.test(baseUrl)) throw new ProviderError(`${label} endpoint must use https://`);
      let res;
      try {
        res = await guardedFetch(`${baseUrl.replace(/\/$/, "")}/v1/turns`, {
          method: "POST", signal,
          headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({
            contract: CONTRACT,
            agent: { id: agent.id, name: agent.name, provider: agent.provider, role: agent.role, model },
            system, transcript: transcript.map(({ raw, ...e }) => e), tools, max_tokens: maxTokens,
          }),
        }, { fetchImpl, lookup, httpsOnly: true, maxBytes: 10_000_000 });
      } catch (err) {
        if (/not publicly reachable|Only https|credentials|Invalid URL/.test(err.message)) throw new ProviderError(`${label} endpoint refused: ${err.message}`);
        throw new ProviderError(`${label} unreachable: ${err.message}`, { retryable: true });
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new ProviderError(`${label} error ${res.status}: ${json?.error || "request failed"}`, { retryable: res.status === 429 || res.status >= 500, status: res.status });
      if (json.contract !== CONTRACT) throw new ProviderError(`${label} reply ${json.contract ? `speaks ${json.contract}` : "does not declare a contract"}, expected ${CONTRACT}`);
      const toolCalls = Array.isArray(json.tool_calls) ? json.tool_calls.filter((c) => c && c.id && c.name).map((c) => ({ id: String(c.id), name: String(c.name), input: c.input && typeof c.input === "object" && !Array.isArray(c.input) ? c.input : {} })) : [];
      if (json.stop === "refusal") throw new ProviderError(`${label} declined this request${json.text ? `: ${String(json.text).slice(0, 300)}` : "."}`);
      return {
        text: String(json.text || "").trim(),
        toolCalls,
        stop: json.stop === "max_tokens" ? "max_tokens" : toolCalls.length ? "tool_use" : "end",
        model: json.model || model || label,
        provider: json.provider,
        usage: {
          input_tokens: Number(json.usage?.input_tokens) || 0,
          output_tokens: Number(json.usage?.output_tokens) || 0,
          cache_read_tokens: Number(json.usage?.cache_read_tokens) || 0,
          cost_usd: json.usage?.cost_usd != null && Number.isFinite(Number(json.usage.cost_usd)) && Number(json.usage.cost_usd) >= 0 ? Number(json.usage.cost_usd) : undefined,
        },
      };
    },
  };
}
