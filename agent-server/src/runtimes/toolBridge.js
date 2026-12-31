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
const WAIT_TOOL = "wait_for_result";
const CLOSE_WAIT_MS = 6 * 60_000; // a look-up that is still running may finish and sign out

const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object"
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v ?? null));

/**
 * One turn's tool calls, the same for every provider:
 *  - calls run one after the other, because an employee has one browser and one DMS session (some CLIs send several at once);
 *  - a question that is still being answered is not asked twice: the same call gets the same answer;
 *  - a CLI that drops a slow call (`callLimitMs`) gets a ticket in time and collects the result with wait_for_result.
 */
export function createCallQueue({ callTool, callLimitMs = null, closeWaitMs = CLOSE_WAIT_MS }) {
  let tail = Promise.resolve();
  let closed = false;
  let tickets = 0;
  const open = new Map(); // key → { ticket, promise }
  const byTicket = new Map();
  const start = (name, input) => {
    const key = `${name} ${canonical(input)}`;
    const same = open.get(key);
    if (same) return same;
    const job = { ticket: String(++tickets), key };
    job.promise = tail.then(() => (closed ? { content: "This turn has ended; the action was not run.", is_error: true } : callTool(name, input)))
      .catch((err) => ({ content: `Tool error: ${err.message}`, is_error: true }));
    tail = job.promise;
    open.set(key, job); byTicket.set(job.ticket, job);
    job.promise.then(() => { job.done = true; if (!job.ticketed) open.delete(key); });
    return job;
  };
  const collect = async (job) => {
    if (callLimitMs) {
      let timer;
      const late = Symbol("late");
      const r = await Promise.race([job.promise, new Promise((res) => { timer = setTimeout(() => res(late), callLimitMs); })]);
      clearTimeout(timer);
      if (r === late) {
        job.ticketed = true;
        return { content: `STILL WORKING, not an error. The action is running and takes longer. Do not start it again. Call ${WAIT_TOOL} with ticket "${job.ticket}" to get its result.` };
      }
    }
    const out = await job.promise;
    open.delete(job.key);
    return out;
  };
  return {
    call(name, input) {
      if (name === WAIT_TOOL) {
        const job = byTicket.get(String(input?.ticket ?? "").trim());
        return job ? collect(job) : Promise.resolve({ content: `There is no ticket "${String(input?.ticket ?? "").slice(0, 20)}".`, is_error: true });
      }
      if (closed) return Promise.resolve({ content: "This turn has ended; the action was not run.", is_error: true });
      return collect(start(name, input));
    },
    /** No new call starts; the one that is running may finish (it signs out of the DMS), so nothing overlaps the next turn. */
    async close() {
      closed = true;
      let timer;
      await Promise.race([tail, new Promise((res) => { timer = setTimeout(res, closeWaitMs); })]);
      clearTimeout(timer);
    },
  };
}
export const waitTool = {
  name: WAIT_TOOL,
  description: "Gives the result of an action that answered STILL WORKING. If it answers STILL WORKING again, call it again with the same ticket.",
  input_schema: { type: "object", additionalProperties: false, properties: { ticket: { type: "string" } }, required: ["ticket"] },
};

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
export async function openToolBridge({ baseDir, tools: given, callTool, callLimitMs = null, nodePath = process.execPath, log = console }) {
  const tools = callLimitMs ? [...given, waitTool] : given;
  const queue = createCallQueue({ callTool, callLimitMs });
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
          if (req.name !== WAIT_TOOL) calls += 1;
          if (!tools.some((t) => t.name === req.name)) { answer({ content: `Unknown tool "${req.name}".`, is_error: true }); return; }
          const out = await queue.call(String(req.name), req.input && typeof req.input === "object" ? req.input : {});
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
      await queue.close();
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
