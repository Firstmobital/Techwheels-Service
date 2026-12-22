// Minimal MCP client over Streamable HTTP (JSON-RPC 2.0): initialize,
// tools/list, tools/call. Responses may be JSON or a single SSE stream.
// Requests go through the outbound SSRF guard (https only, public addresses,
// no redirects followed).
import { guardedFetch } from "./net.js";

const PROTOCOL = "2025-06-18";

function parseBody(text, contentType) {
  if (contentType.includes("text/event-stream")) {
    const messages = text.split(/\n\n/).map((chunk) => chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("")).filter(Boolean);
    return messages.map((m) => JSON.parse(m));
  }
  return text ? [JSON.parse(text)] : [];
}

export function createMcpClient({ url, token, fetchImpl, lookup, timeoutMs = 30_000 }) {
  let sessionId;
  let nextId = 1;
  let initialized = false;

  async function rpc(method, params, { notify = false } = {}) {
    const id = notify ? undefined : nextId++;
    const res = await guardedFetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL,
        ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}), ...(notify ? {} : { id }) }),
    }, { fetchImpl, lookup, httpsOnly: true, maxBytes: 5_000_000 });
    sessionId = res.headers.get("mcp-session-id") || sessionId;
    if (notify) return null;
    const text = await res.text();
    if (!res.ok) throw new Error(`MCP ${method} failed: HTTP ${res.status} ${text.slice(0, 200)}`);
    const msg = parseBody(text, res.headers.get("content-type") || "").find((m) => m.id === id);
    if (!msg) throw new Error(`MCP ${method}: no response`);
    if (msg.error) throw new Error(`MCP ${method}: ${msg.error.message || "error"}`);
    return msg.result;
  }

  async function init() {
    if (initialized) return;
    await rpc("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "techwheels-ai-os", version: "1.0.0" } });
    await rpc("notifications/initialized", undefined, { notify: true });
    initialized = true;
  }

  return {
    async listTools() {
      await init();
      const tools = [];
      let cursor;
      for (let page = 0; page < 10; page++) {
        const r = await rpc("tools/list", cursor ? { cursor } : {});
        tools.push(...(r.tools || []));
        if (!r.nextCursor) break;
        cursor = r.nextCursor;
      }
      return tools;
    },
    async callTool(name, args) {
      await init();
      const r = await rpc("tools/call", { name, arguments: args || {} });
      const text = (r.content || []).map((c) => (c.type === "text" ? c.text : `[${c.type} content]`)).join("\n");
      return { text: text || JSON.stringify(r.structuredContent ?? {}), isError: !!r.isError };
    },
  };
}
