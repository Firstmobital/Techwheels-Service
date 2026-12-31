// AI OS tools for agents on signed-in CLIs: the stdio MCP server, the per-turn
// socket bridge, each CLI's MCP flags, and the harness running live CLI tool
// calls through the same permissions, approvals and pauses as API agents.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../src/runtimes/mcpStdio.js";
import { openToolBridge, MCP_SERVER_NAME } from "../src/runtimes/toolBridge.js";
import { PROFILES } from "../src/runtimes/profiles.js";
import { createAgentHost } from "../src/runtimes/host.js";
import { createMemoryStore, makeAgent } from "./memoryStore.js";
import { runTask } from "../src/harness.js";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fakeCli");
const NODE_DIR = path.dirname(process.execPath);
const LOOKUP = { name: "lookup", description: "Read rows", input_schema: { type: "object", properties: { q: { type: "string" } } } };

test("stdio MCP server: initialize, list and call relay to the bridge", async () => {
  const sent = [];
  const relayImpl = async (req) => { sent.push(req); return req.method === "list" ? { tools: [LOOKUP] } : { content: `rows for ${req.input.q}`, is_error: false }; };
  const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, { relayImpl });
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.equal(init.result.serverInfo.name, "techwheels");
  assert.equal(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }, { relayImpl }), null);
  const list = await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { relayImpl });
  assert.deepEqual(list.result.tools.map((t) => [t.name, t.inputSchema.type]), [["lookup", "object"]]);
  const call = await handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "lookup", arguments: { q: "x" } } }, { relayImpl });
  assert.deepEqual(call.result, { content: [{ type: "text", text: "rows for x" }], isError: false });
  const bad = await handle({ jsonrpc: "2.0", id: 4, method: "nope" }, { relayImpl });
  assert.equal(bad.error.code, -32601);
  assert.deepEqual(sent.map((r) => r.method), ["list", "call"]);
});

test("bridge: private socket, token required, unknown tools refused, removed on close", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aios-br-"));
  const calls = [];
  const b = await openToolBridge({ baseDir: base, tools: [LOOKUP], callTool: async (n, i) => { calls.push([n, i]); return { content: "ok" }; } });
  assert.equal(fs.statSync(b.dir).mode & 0o777, 0o700);
  assert.equal(b.mcp.name, MCP_SERVER_NAME);
  assert.equal(b.mcp.env.TW_MCP_TOKEN, b.token);
  const { relay } = await import("../src/runtimes/mcpStdio.js");
  try {
    assert.deepEqual(await relay(b.socketPath, "wrong-token", { method: "call", name: "lookup", input: {} }), { error: "Not authorised" });
    assert.deepEqual((await relay(b.socketPath, b.token, { method: "list" })).tools.map((t) => t.name), ["lookup"]);
    assert.equal((await relay(b.socketPath, b.token, { method: "call", name: "rm_rf", input: {} })).is_error, true);
    assert.deepEqual(await relay(b.socketPath, b.token, { method: "call", name: "lookup", input: { q: 1 } }), { content: "ok", is_error: false });
    assert.deepEqual(calls, [["lookup", { q: 1 }]], "refused calls never reach the tools");
  } finally { await b.close(); }
  assert.equal(fs.existsSync(b.dir), false);
});

test("each CLI gets the techwheels MCP server only when tools are bridged", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aios-pf-"));
  const mcp = { name: "techwheels", command: "/usr/bin/node", args: ["/app/mcpStdio.js"], env: { TW_MCP_SOCKET: "/s", TW_MCP_TOKEN: "t" }, dir };
  const base = { prompt: "hi", system: "sys", model: "m", mode: "chat", maxTurns: 4, workspace: dir };
  const flat = (t) => (Array.isArray(t) ? t : t.args).join(" ");
  for (const [rt, pr] of Object.entries(PROFILES)) {
    const without = pr.turn({ ...base });
    assert.doesNotMatch(flat(without) + JSON.stringify(without.env || {}), /techwheels/, `${rt} without tools`);
    const withMcp = pr.turn({ ...base, mcp });
    const all = flat(withMcp) + JSON.stringify(withMcp.env || {}) + JSON.stringify(withMcp.files || []);
    assert.match(all, /techwheels/, `${rt} with tools`);
    assert.match(all, /mcpStdio\.js/, `${rt} starts the bridge`);
  }
  const c = PROFILES.claude_code.turn({ ...base, mcp });
  assert.ok(c.args.includes("--strict-mcp-config"));
  assert.equal(c.args[c.args.indexOf("--allowedTools") + 1], "mcp__techwheels");
  assert.equal(c.args[c.args.indexOf("--tools") + 1], "", "built-in tools stay off in chat mode");
  const cfg = JSON.parse(c.files[0].content);
  assert.deepEqual(cfg.mcpServers.techwheels.env, mcp.env);
  const cur = PROFILES.cursor.turn({ ...base, mcp });
  assert.ok(!cur.args.includes("--mode"), "Cursor works in its normal mode when tools are bridged, never in plan mode");
  const perms = JSON.parse(cur.files.find((f) => f.path.endsWith("cli.json")).content).permissions;
  assert.ok(perms.deny.includes("Shell(*)") && perms.deny.some((d) => d.startsWith("Write(")), "no shell and no files beside the AI OS tools");
  assert.ok(cur.args.includes("--force"), "Cursor pre-approves tool runs for MCP");
  const curPlain = PROFILES.cursor.turn({ ...base });
  assert.equal(curPlain.args[0], "-p");
  assert.equal(curPlain.args[curPlain.args.indexOf("--mode") + 1], "ask", "Cursor stays in ask mode without tools");
  assert.equal(curPlain.args.at(-1), "sys\n\n---\n\nhi", "Cursor prompt is the final positional argument");
  const curDefault = PROFILES.cursor.turn({ prompt: base.prompt, system: base.system, mode: base.mode, workspace: dir });
  assert.equal(curDefault.args[curDefault.args.indexOf("--model") + 1], "composer-2.5", "Cursor defaults model when registry model is empty");
});

// Codex refuses MCP calls under approval_policy="never" ("MCP tool call requires
// approval, but approval policy is never") unless the server is pre-approved.
test("codex: only the AI OS bridge is pre-approved; prompts, sandbox and other servers are unchanged", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aios-cx-"));
  const mcp = { name: "techwheels", command: "/usr/bin/node", args: ["/app/mcpStdio.js"], env: { TW_MCP_SOCKET: "/s", TW_MCP_TOKEN: "t" }, dir };
  const base = { prompt: "hi", mode: "chat", workspace: dir };
  const { args } = PROFILES.codex.turn({ ...base, mcp });
  const settings = args.filter((_, i) => args[i - 1] === "-c");
  assert.deepEqual(settings.filter((x) => /approval/.test(x)), ['approval_policy="never"', 'mcp_servers.techwheels.default_tools_approval_mode="approve"']);
  assert.equal(args[args.indexOf("-s") + 1], "read-only", "shell and files stay sandboxed");
  assert.ok(!args.some((x) => /dangerously|full-auto|danger-full-access|yolo/.test(x)));
  assert.ok(!PROFILES.codex.turn(base).args.some((x) => /approval/.test(x)), "nothing is pre-approved without the bridge");
});

async function claudeHost() {
  const store = createMemoryStore({});
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aios-host-"));
  const env = { PATH: "/usr/bin:/bin", AI_OS_CLI_PATH: `${FAKE}:${NODE_DIR}`, AI_OS_HOST_ID: "host-test", AI_OS_HOST_NAME: "Test host", SUPABASE_SERVICE_ROLE_KEY: "x" };
  const host = createAgentHost({ cfg: {}, store, env, dataDir, log: { log() {}, warn() {} } });
  await host.init();
  const id = "aaaaaaaa-0000-4000-8000-0000000000aa";
  const tokenDir = path.join(dataDir, "accounts", id, "secrets");
  fs.mkdirSync(tokenDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(tokenDir, "token"), "sk-ant-oat01-" + "B".repeat(40), { mode: 0o600 });
  return { host, dataDir, account: { id, runtime: "claude_code", auth_method: "browser", status: "signed_in" } };
}

test("a real CLI turn reaches AI OS tools through MCP", async () => {
  const { host, dataDir, account } = await claudeHost();
  const seen = [];
  const r = await host.runTurn(account, {
    prompt: 'Check rows.\nCALL lookup {"q":"overdue"}', mode: "chat", agentId: "agent-1", tools: [LOOKUP],
    callTool: async (name, input) => { seen.push([name, input]); return { content: "12 overdue\nmore" }; },
  });
  assert.match(r.text, /server=techwheels/);
  assert.match(r.text, /allowed=mcp__techwheels/);
  assert.match(r.text, /tools=lookup/);
  assert.match(r.text, /lookup=12 overdue/);
  assert.deepEqual(seen, [["lookup", { q: "overdue" }]]);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "tmp")).filter((n) => n.startsWith("mcp-")), [], "bridge removed after the turn");
  const plain = await host.runTurn(account, { prompt: "hi", mode: "chat", agentId: "agent-1" });
  assert.match(plain.text, /^OK \(no tools\)/, "no tools: no MCP server");
});

// An adapter that behaves like a CLI with live tools: it calls the bridged
// tools during the turn, then answers.
function liveAdapter(script) {
  const calls = [];
  return {
    liveTools: true, calls,
    async complete(req) {
      calls.push({ transcript: structuredClone(req.transcript), tools: req.tools?.map((t) => t.name) });
      const step = script[calls.length - 1];
      if (!step) throw new Error(`No scripted turn #${calls.length}`);
      const outputs = [];
      for (const [name, input] of step.calls || []) outputs.push(await req.callTool(name, input));
      return { text: typeof step.text === "function" ? step.text(outputs) : step.text, toolCalls: [], stop: "end", model: "cli", usage: { input_tokens: 10, output_tokens: 5 } };
    },
  };
}
function liveSetup(agent, script, tools) {
  const store = createMemoryStore({ agents: [agent] });
  const adapter = liveAdapter(script);
  const deps = { store, cfg: { env: {} }, adapters: { claude: adapter, openai: adapter, gemini: adapter }, engine: () => adapter, buildTools: async () => tools };
  return { store, adapter, deps };
}
async function claimAndRun(store, deps) {
  const [task] = await store.claimTasks("test-runner", ["techwheels_runner", "crm_native", "switch", "agent_host"], 1);
  assert.ok(task);
  await runTask(task, deps);
  return store.getTask(task.id);
}
const toolSet = (executed) => [{
  name: "send_whatsapp", description: "send", input_schema: { type: "object", properties: {} }, operation: "external_send",
  summarize: (i) => `Send "${i.text}"`, async execute(input) { executed.push(input); return { content: "sent" }; },
}, {
  name: "lookup", description: "read", input_schema: { type: "object", properties: {} }, operation: "read",
  async execute() { return { content: "42 rows" }; },
}];

test("live CLI tool calls: a read tool runs and the turn completes", async () => {
  const agent = makeAgent({ access: { operations: ["read"] } });
  const { store, adapter, deps } = liveSetup(agent, [{ calls: [["lookup", {}]], text: (o) => `Found: ${o[0].content}` }], toolSet([]));
  await store.insertTask({ title: "Count", instruction: "Count rows", agent_id: agent.id });
  const t = await claimAndRun(store, deps);
  assert.equal(t.status, "completed");
  assert.equal(t.output, "Found: 42 rows");
  assert.equal(adapter.calls.length, 1);
  assert.deepEqual(adapter.calls[0].tools.sort(), ["lookup", "send_whatsapp"]);
});

test("live CLI tool calls: operations not granted are refused", async () => {
  const agent = makeAgent({ access: { operations: ["read"] } });
  const executed = [];
  const { store, deps } = liveSetup(agent, [{ calls: [["send_whatsapp", { text: "x" }]], text: (o) => (o[0].is_error ? `refused: ${o[0].content}` : "sent") }], toolSet(executed));
  await store.insertTask({ title: "Send", instruction: "Send", agent_id: agent.id });
  const t = await claimAndRun(store, deps);
  assert.equal(executed.length, 0);
  assert.match(t.output, /^refused: /);
});

test("live CLI tool calls: approval pauses the task, then the next turn sees the result", async () => {
  const agent = makeAgent({ access: { operations: ["read", "external_send"] } });
  const executed = [];
  const { store, adapter, deps } = liveSetup(agent, [
    { calls: [["lookup", {}], ["send_whatsapp", { text: "Your car is ready" }]], text: "Waiting for approval." },
    { text: "Done: sent." },
  ], toolSet(executed));
  await store.insertTask({ title: "Notify", instruction: "Notify customer", agent_id: agent.id });
  let t = await claimAndRun(store, deps);
  assert.equal(t.status, "awaiting_approval");
  assert.equal(executed.length, 0, "nothing sent before approval");
  assert.equal(store._s.approvals[0].summary, 'Send "Your car is ready"');

  store._s.approvals[0].status = "approved";
  t.status = "queued";
  t = await claimAndRun(store, deps);
  assert.equal(t.status, "completed");
  assert.equal(t.output, "Done: sent.");
  assert.deepEqual(executed, [{ text: "Your car is ready" }]);
  const tr = adapter.calls[1].transcript;
  const asked = tr.find((e) => e.role === "assistant" && e.tool_calls?.length);
  assert.deepEqual(asked.tool_calls.map((c) => c.name), ["lookup", "send_whatsapp"]);
  const results = tr.find((e) => e.role === "tool").results.map((r) => r.content);
  assert.deepEqual(results, ["42 rows", "sent"], "the next CLI turn sees both results");
});
