#!/usr/bin/env node
// MCP server (stdio, newline-delimited JSON-RPC 2.0) that an agent CLI starts
// for one turn. It holds no credentials and runs no tools itself: every
// tools/list and tools/call is relayed over a private Unix socket to the
// agent server process that started the CLI, which applies the agent's
// permissions, approvals and guardrails and runs the tool there.
//
//   env TW_MCP_SOCKET  socket path opened by toolBridge.js for this turn
//   env TW_MCP_TOKEN   one-time token for that socket
import net from "node:net";
import readline from "node:readline";
import process from "node:process";

const SOCKET = process.env.TW_MCP_SOCKET;
const TOKEN = process.env.TW_MCP_TOKEN;
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export function relay(socketPath, token, request, timeoutMs = 15 * 60_000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); reject(new Error("The AI OS tool bridge did not answer in time")); }, timeoutMs);
    sock.setEncoding("utf8");
    sock.on("connect", () => sock.write(`${JSON.stringify({ ...request, token })}\n`));
    sock.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      clearTimeout(timer);
      sock.end();
      try { resolve(JSON.parse(buf.slice(0, i))); } catch (err) { reject(err); }
    });
    sock.on("error", (err) => { clearTimeout(timer); reject(err); });
  });
}

export async function handle(msg, { relayImpl = (req) => relay(SOCKET, TOKEN, req) } = {}) {
  const { id, method, params } = msg || {};
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (id === undefined || id === null) return null; // notification: nothing to answer
  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "techwheels", version: "1.0.0" },
        instructions: "Techwheels AI OS tools for this AI employee: CRM data, memory, messages and delegation, with the employee's own permissions. Some actions wait for human approval.",
      });
    }
    case "ping": return reply({});
    case "tools/list": {
      const r = await relayImpl({ method: "list" });
      if (r.error) return fail(-32603, r.error);
      return reply({ tools: (r.tools || []).map((t) => ({ name: t.name, description: t.description || "", inputSchema: t.input_schema || { type: "object", properties: {} } })) });
    }
    case "tools/call": {
      const r = await relayImpl({ method: "call", name: params?.name, input: params?.arguments || {} });
      if (r.error) return reply({ content: [{ type: "text", text: r.error }], isError: true });
      const images = (r.images || []).map((i) => ({ type: "image", mimeType: i.mimeType, data: i.data }));
      return reply({ content: [{ type: "text", text: String(r.content ?? "") }, ...images], isError: !!r.is_error });
    }
    case "resources/list": return reply({ resources: [] });
    case "prompts/list": return reply({ prompts: [] });
    default: return fail(-32601, `Method not found: ${method}`);
  }
}

function main() {
  if (!SOCKET || !TOKEN) { process.stderr.write("TW_MCP_SOCKET and TW_MCP_TOKEN are required\n"); process.exit(2); }
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`); return; }
    let out;
    try { out = await handle(msg); } catch (err) { out = { jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(err.message || err) } }; }
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
  });
  rl.on("close", () => process.exit(0));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
