// Per-turn tool bridge between an agent CLI and this agent server.
//
// The CLI starts mcpStdio.js as an MCP server; that process relays each
// tools/list and tools/call here over a Unix socket (0600, in a 0700
// directory, removed when the turn ends), authenticated by a random token.
// Tools run in this process, through the harness's normal checks, so the
// CLI never holds a Supabase key or any connector secret.
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MCP_SERVER_NAME = "techwheels";
export const MCP_STDIO_SCRIPT = fileURLToPath(new URL("./mcpStdio.js", import.meta.url));
const MAX_LINE = 2_000_000;

function sameToken(a, b) {
  const x = Buffer.from(String(a || "")); const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Opens the bridge. `tools` are {name, description, input_schema};
 * `callTool(name, input)` resolves to {content, is_error, images?: [{mimeType, data (base64)}]}.
 * Returns { socketPath, token, dir, mcp, close }. `mcp` is the stdio server
 * spec the CLI profiles turn into their own MCP configuration.
 */
export async function openToolBridge({ baseDir, tools, callTool, nodePath = process.execPath, log = console }) {
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(baseDir, "mcp-"));
  fs.chmodSync(dir, 0o700);
  const socketPath = path.join(dir, "s.sock");
  const token = crypto.randomBytes(32).toString("hex");
  const sockets = new Set();
  let calls = 0;

  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    sock.setEncoding("utf8");
    let buf = "";
    let done = false;
    const answer = (obj) => { if (!done) { done = true; sock.end(`${JSON.stringify(obj)}\n`); } };
    sock.on("data", async (d) => {
      buf += d;
      if (buf.length > MAX_LINE) { answer({ error: "Request too large" }); return; }
      const i = buf.indexOf("\n");
      if (i < 0 || done) return;
      let req;
      try { req = JSON.parse(buf.slice(0, i)); } catch { answer({ error: "Bad request" }); return; }
      if (!sameToken(req.token, token)) { answer({ error: "Not authorised" }); return; }
      try {
        if (req.method === "list") answer({ tools });
        else if (req.method === "call") {
          calls += 1;
          if (!tools.some((t) => t.name === req.name)) { answer({ content: `Unknown tool "${req.name}".`, is_error: true }); return; }
          const out = await callTool(String(req.name), req.input && typeof req.input === "object" ? req.input : {});
          answer({ content: String(out?.content ?? ""), is_error: !!out?.is_error, ...(out?.images?.length ? { images: out.images } : {}) });
        } else answer({ error: "Unknown method" });
      } catch (err) {
        log.warn?.("[tool-bridge] call failed", err.message);
        answer({ content: `Tool error: ${err.message}`, is_error: true });
      }
    });
    sock.on("error", () => {});
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });
  fs.chmodSync(socketPath, 0o600);

  return {
    socketPath, token, dir, get calls() { return calls; },
    mcp: { name: MCP_SERVER_NAME, command: nodePath, args: [MCP_STDIO_SCRIPT], env: { TW_MCP_SOCKET: socketPath, TW_MCP_TOKEN: token }, dir },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
