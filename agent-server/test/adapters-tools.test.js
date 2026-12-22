import test from "node:test";
import assert from "node:assert/strict";
import { toClaudeMessages, createClaudeAdapter } from "../src/adapters/claude.js";
import { toOpenAIMessages, createOpenAIAdapter } from "../src/adapters/openai.js";
import { toGeminiContents, toGeminiSchema, createGeminiAdapter } from "../src/adapters/gemini.js";
import { createEngineAdapter, CONTRACT } from "../src/adapters/engine.js";
import { planCrmQuery } from "../src/tools/crm.js";
import { isPrivateAddress, assertPublicUrl, htmlToText } from "../src/tools/net.js";
import { createMcpClient } from "../src/tools/mcp.js";
import { readSecret } from "../src/config.js";
import { buildToolset } from "../src/tools/index.js";
import { createMemoryStore, makeAgent } from "./memoryStore.js";

const transcript = [
  { role: "user", text: "hi" },
  { role: "assistant", text: "checking", tool_calls: [{ id: "c1", name: "lookup", input: { q: 1 } }] },
  { role: "tool", results: [{ id: "c1", name: "lookup", content: "42", is_error: false }] },
];

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
const jsonResponse = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("Claude: transcript mapping replays native content and tool results", () => {
  const m = toClaudeMessages(transcript);
  assert.deepEqual(m[1].content.map((b) => b.type), ["text", "tool_use"]);
  assert.deepEqual(m[2], { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "42", is_error: false }] });
  const raw = [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: "x" }];
  assert.deepEqual(toClaudeMessages([{ role: "user", text: "a" }, { role: "assistant", raw: { provider: "claude", content: raw } }])[1].content, raw);
});

test("Claude: request uses adaptive defaults, caching, effort and server-side fallbacks", async () => {
  let params;
  const client = { beta: { messages: { create: async (p) => { params = p; return { model: "claude-opus-5-5", stop_reason: "tool_use", usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 3 }, content: [{ type: "text", text: "ok" }, { type: "tool_use", id: "tu", name: "lookup", input: { a: 1 } }] }; } } } };
  const out = await createClaudeAdapter({ client }).complete({ model: "claude-opus-5-5", system: "S", transcript, tools: [{ name: "lookup", description: "d", input_schema: { type: "object" } }], effort: "high" });
  assert.equal(params.thinking, undefined, "thinking left to the model default (adaptive)");
  assert.deepEqual(params.output_config, { effort: "high" });
  assert.deepEqual(params.system[0].cache_control, { type: "ephemeral" });
  assert.equal(params.fallbacks, "default");
  assert.deepEqual(params.betas, ["server-side-fallback-2026-07-01"]);
  assert.deepEqual(out.toolCalls, [{ id: "tu", name: "lookup", input: { a: 1 } }]);
  assert.deepEqual(out.usage, { input_tokens: 15, output_tokens: 3, cache_read_tokens: 100 });
  assert.equal(out.raw.provider, "claude");
  const haiku = createClaudeAdapter({ client });
  await haiku.complete({ model: "claude-haiku-5-5", system: "S", transcript, tools: [] });
  assert.equal(params.fallbacks, undefined, "no server-side fallback on Haiku");
  assert.equal(params.tools, undefined);
});

test("Claude: refusals become clear errors", async () => {
  const client = { beta: { messages: { create: async () => ({ stop_reason: "refusal", stop_details: { category: "cyber" }, content: [], usage: {} }) } } };
  await assert.rejects(createClaudeAdapter({ client }).complete({ model: "claude-opus-5-5", system: "", transcript, tools: [] }), /declined this request \(cyber\)/);
});

test("OpenAI: messages, tools and usage", async () => {
  const msgs = toOpenAIMessages("S", transcript);
  assert.equal(msgs[0].role, "system");
  assert.equal(msgs[2].tool_calls[0].function.arguments, '{"q":1}');
  assert.deepEqual(msgs[3], { role: "tool", tool_call_id: "c1", content: "42" });
  let body;
  const fetchImpl = async (_u, init) => { body = JSON.parse(init.body); return jsonResponse({ model: "gpt-5", choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "x", function: { name: "lookup", arguments: "{bad" } }] } }], usage: { prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 20 } } }); };
  const out = await createOpenAIAdapter({ apiKey: "k", fetchImpl }).complete({ model: "gpt-5", system: "S", transcript, tools: [{ name: "lookup", description: "d", input_schema: { type: "object" } }] });
  assert.equal(body.tools[0].function.name, "lookup");
  assert.deepEqual(out.usage, { input_tokens: 30, output_tokens: 5, cache_read_tokens: 20 });
  assert.equal(out.toolCalls[0].input.__invalid_json, "{bad", "invalid JSON is flagged, not executed");
  await assert.rejects(createOpenAIAdapter({ apiKey: "k", fetchImpl: async () => jsonResponse({ error: { message: "slow down" } }, 429) }).complete({ model: "gpt-5", system: "", transcript, tools: [] }), (e) => e.retryable === true);
});

test("Gemini: schema cleanup, function calls and thought replay", async () => {
  assert.deepEqual(toGeminiSchema({ type: "object", additionalProperties: false, properties: { a: { type: "string", default: "x" } } }), { type: "object", properties: { a: { type: "string" } } });
  const contents = toGeminiContents(transcript);
  assert.deepEqual(contents[1].parts[1], { functionCall: { name: "lookup", args: { q: 1 } } });
  assert.deepEqual(contents[2].parts[0], { functionResponse: { name: "lookup", response: { content: "42" } } });
  const parts = [{ text: "thinking", thought: true }, { functionCall: { name: "lookup", args: {} }, thoughtSignature: "abc" }];
  const fetchImpl = async (url, init) => { assert.match(url, /gemini-2.5-pro:generateContent$/); assert.equal(init.headers["x-goog-api-key"], "k"); return jsonResponse({ candidates: [{ content: { parts }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 2, thoughtsTokenCount: 3 } }); };
  const out = await createGeminiAdapter({ apiKey: "k", fetchImpl }).complete({ model: "gemini-2.5-pro", system: "S", transcript, tools: [] });
  assert.equal(out.text, "", "thought text is not shown as the answer");
  assert.equal(out.toolCalls[0].name, "lookup");
  assert.deepEqual(out.raw.content, parts, "thought signatures kept for replay");
  assert.equal(out.usage.output_tokens, 5);
});

test("Engine contract adapter (Switch / Cursor / Custom)", async () => {
  let req;
  const fetchImpl = async (url, init) => { req = { url, init, body: JSON.parse(init.body) }; return jsonResponse({ contract: CONTRACT, text: "done", tool_calls: [{ id: "1", name: "crm_query", input: {} }, { name: "bad" }], usage: { input_tokens: 3, output_tokens: 4, cost_usd: 0.01 }, model: "claude-opus-5-5", provider: "Switch/Claude Code" }); };
  const adapter = createEngineAdapter({ baseUrl: "https://switch.example/", token: "t", label: "Switch", fetchImpl, lookup: publicLookup });
  const out = await adapter.complete({ agent: { id: "a", name: "A", provider: "Claude Code" }, model: "m", system: "S", transcript: [{ role: "assistant", text: "x", raw: { provider: "claude", content: [] } }], tools: [] });
  assert.equal(req.url, "https://switch.example/v1/turns");
  assert.equal(req.init.headers.authorization, "Bearer t");
  assert.equal(req.body.contract, CONTRACT);
  assert.equal(req.body.transcript[0].raw, undefined, "provider-native content never leaves for another engine");
  assert.equal(out.toolCalls.length, 1, "malformed tool calls dropped");
  assert.equal(out.usage.cost_usd, 0.01);
  await assert.rejects(createEngineAdapter({ baseUrl: "http://evil.example", fetchImpl }).complete({ agent: {}, transcript: [], tools: [] }), /https/);
  await assert.rejects(createEngineAdapter({ baseUrl: "https://x", lookup: publicLookup, fetchImpl: async () => jsonResponse({ contract: "other/v9" }) }).complete({ agent: {}, transcript: [], tools: [] }), /expected/);
  await assert.rejects(createEngineAdapter({ baseUrl: "https://x", lookup: publicLookup, fetchImpl: async () => jsonResponse({ text: "no contract" }) }).complete({ agent: {}, transcript: [], tools: [] }), /does not declare a contract/);
  let called = false;
  const spy = async () => { called = true; return jsonResponse({ contract: CONTRACT }); };
  await assert.rejects(createEngineAdapter({ baseUrl: "https://metadata.example", lookup: async () => [{ address: "169.254.169.254", family: 4 }], fetchImpl: spy }).complete({ agent: {}, transcript: [], tools: [] }), /not publicly reachable/);
  await assert.rejects(createEngineAdapter({ baseUrl: "https://[::ffff:7f00:1]", fetchImpl: spy }).complete({ agent: {}, transcript: [], tools: [] }), /not publicly reachable/);
  await assert.rejects(createEngineAdapter({ baseUrl: "http://localhost:8080", fetchImpl: spy }).complete({ agent: {}, transcript: [], tools: [] }), /https/);
  assert.equal(called, false, "nothing is sent to a refused engine endpoint");
});

test("CRM planner enforces modules, columns, branches and limits", () => {
  const agent = { access: { modules: ["service_bookings"], branches: ["Sitapura"], operations: ["read"] } };
  const plan = planCrmQuery(agent, { table: "service_bookings", filters: { status: "open", assigned_sa: ["A", "B"] }, date_from: "2026-12-01", limit: 500 });
  assert.equal(plan.branch.col, "branch");
  assert.equal(plan.limit, 100);
  assert.ok(!plan.columns.includes("customer_phone"), "contact details hidden by default");
  assert.deepEqual(plan.filters.map((f) => f.op), ["eq", "in", "gte"]);
  assert.equal(planCrmQuery(agent, { table: "service_booking_followups", mode: "count" }).branch.col, "service_bookings.branch");
  assert.throws(() => planCrmQuery(agent, { table: "complaint_tickets" }), /no read access to the complaints/);
  assert.throws(() => planCrmQuery(agent, { table: "service_bookings", columns: ["customer_phone"] }), /not available/);
  assert.throws(() => planCrmQuery(agent, { table: "service_bookings", filters: { "status;drop": 1 } }), /not available/);
  assert.throws(() => planCrmQuery(agent, { table: "service_bookings", filters: { status: { or: 1 } } }), /plain value/);
  assert.throws(() => planCrmQuery(agent, { table: "service_bookings", date_from: "yesterday" }), /ISO date/);
  assert.throws(() => planCrmQuery({ access: { modules: ["service_bookings"], operations: [] } }, { table: "service_bookings" }), /no read access/);
  assert.ok(planCrmQuery({ access: { modules: ["service_bookings"], operations: ["read"], include_contact_details: true } }, { table: "service_bookings", columns: ["customer_phone"] }));
});

test("network guard blocks private and metadata addresses", async () => {
  for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.20.1.1", "192.168.1.1", "100.64.0.1", "::1", "fd00::1", "::ffff:10.0.0.1", "0.0.0.0",
    // IPv4-mapped forms as the WHATWG URL parser normalises them, NAT64, site/link-local, 6to4 of private v4.
    "::ffff:7f00:1", "[::ffff:7f00:1]", "::ffff:a9fe:a9fe", "::ffff:169.254.169.254", "::ffff:a00:1", "64:ff9b::7f00:1", "64:ff9b:1::1", "fec0::1", "febf::1", "fe80::1", "fe90::1",
    "fd00:ec2::254", "::127.0.0.1", "2002:7f00:1::", "2001:db8::1", "ff02::1", "::", "not-an-ip"]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8", "::ffff:808:808", "2002:808:808::1"]) assert.equal(isPrivateAddress(ip), false, ip);
  assert.equal(new URL("http://[::ffff:127.0.0.1]/").hostname, "[::ffff:7f00:1]", "parser form under test");
  await assert.rejects(assertPublicUrl("http://[::ffff:127.0.0.1]/"), /not publicly reachable/);
  await assert.rejects(assertPublicUrl("http://[::ffff:169.254.169.254]/latest/meta-data"), /not publicly reachable/);
  await assert.rejects(assertPublicUrl("http://metadata.google.internal/"), /not publicly reachable/);
  await assert.rejects(assertPublicUrl("http://foo.localhost/"), /not publicly reachable/);
  await assert.rejects(assertPublicUrl("http://internal.example", async () => [{ address: "10.1.2.3" }]), /not publicly reachable/);
  await assert.rejects(assertPublicUrl("file:///etc/passwd"), /Only http/);
  await assert.rejects(assertPublicUrl("https://user:pw@example.com"), /credentials/);
  assert.ok(await assertPublicUrl("https://example.com", async () => [{ address: "93.184.216.34" }]));
  assert.equal(htmlToText("<p>Hi&nbsp;<b>there</b></p><script>x()</script>"), "Hi there");
});

test("MCP client: initialize once, list and call tools over JSON and SSE", async () => {
  const seen = [];
  const fetchImpl = async (_url, init) => {
    const msg = JSON.parse(init.body);
    seen.push([msg.method, init.headers["mcp-session-id"], init.headers.authorization]);
    if (msg.method === "initialize") return jsonResponse({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18" } }, 200, { "mcp-session-id": "S1" });
    if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (msg.method === "tools/list") return jsonResponse({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "search", inputSchema: { type: "object" } }] } });
    return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "found 3" }] } })}\n\n`, { headers: { "content-type": "text/event-stream" } });
  };
  const client = createMcpClient({ url: "https://mcp.example/mcp", token: "tok", fetchImpl, lookup: publicLookup });
  assert.deepEqual((await client.listTools()).map((t) => t.name), ["search"]);
  assert.deepEqual(await client.callTool("search", { q: "x" }), { text: "found 3", isError: false });
  assert.deepEqual(seen.map((s) => s[0]), ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  assert.equal(seen[3][1], "S1", "session id carried");
  assert.equal(seen[0][2], "Bearer tok");
});

test("secrets: only AI_OS_SECRET_* can be read", () => {
  assert.equal(readSecret({ AI_OS_SECRET_SLACK: "x" }, "AI_OS_SECRET_SLACK"), "x");
  assert.throws(() => readSecret({ SUPABASE_SERVICE_ROLE_KEY: "y" }, "SUPABASE_SERVICE_ROLE_KEY"), /AI_OS_SECRET_/);
  assert.equal(readSecret({}, undefined), undefined);
});

test("toolset reflects grants, connectors and MCP allow-lists", async () => {
  const peer = makeAgent({ name: "AI COO" });
  const agent = makeAgent({ tools: ["crm", "browser", "docs", "slack_ops", "gmail_off"], access: { modules: ["job_cards"], operations: ["read", "browse", "delegate", "memory_write", "external_send"] }, can_delegate_to: [peer.id] });
  const connectors = [
    { id: "1", key: "crm", kind: "crm", enabled: true, config: {} },
    { id: "2", key: "browser", kind: "browser", enabled: true, config: {} },
    { id: "3", key: "docs", kind: "mcp", enabled: true, endpoint_url: "https://mcp.example", config: { allowed_tools: ["search"], approval_tools: ["search"] } },
    { id: "4", key: "slack_ops", kind: "slack", enabled: true, config: {} },
    { id: "5", key: "gmail_off", kind: "gmail", enabled: false, config: {} },
    { id: "6", key: "github", kind: "github", enabled: true, config: {} },
  ];
  const store = createMemoryStore({ agents: [agent, peer], connectors });
  const mcpFactory = () => ({ listTools: async () => [{ name: "search", description: "Search docs", inputSchema: { type: "object" } }, { name: "delete_all", inputSchema: { type: "object" } }], callTool: async () => ({ text: "ok" }) });
  const tools = await buildToolset({ agent, task: { id: "t", depth: 0 }, store, cfg: { env: {} }, settings: { max_delegation_depth: 3 }, connectors, agents: [agent, peer], mcpFactory });
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["crm_query", "delegate_task", "fetch_url", "mcp__docs__search", "remember", "search_knowledge", "send__slack_ops", "task_status"]);
  const mcp = tools.find((t) => t.name === "mcp__docs__search");
  assert.equal(mcp.alwaysApprove, true);
  assert.equal(tools.find((t) => t.name === "send__slack_ops").operation, "external_send");
  assert.equal(connectors[2].status, "ok");
});

test("agents with imported files get list_files and read_file, scoped to their own folder", async () => {
  const agent = makeAgent({ id: "imp", tools: [], access: { modules: [], operations: ["read"] } });
  const other = makeAgent({ id: "other", tools: [], access: { modules: [], operations: ["read"] } });
  const store = createMemoryStore({ agents: [agent, other], agentFiles: {
    imp: [{ name: "notes.md", mime: "text/markdown", text: "# Pricing notes" }, { name: "deck.pdf", mime: "application/pdf", bytes: 1234 }],
    other: [{ name: "secret.txt", mime: "text/plain", text: "not yours" }],
  } });
  const build = (a) => buildToolset({ agent: a, task: { id: "t", depth: 0 }, store, cfg: { env: {} }, settings: {}, connectors: [], agents: [agent, other] });
  const tools = await build(agent);
  const list = tools.find((t) => t.name === "list_files");
  const read = tools.find((t) => t.name === "read_file");
  assert.match((await list.execute({})).content, /notes\.md.*\n.*deck\.pdf/);
  assert.equal((await read.execute({ name: "notes.md" })).content, "# Pricing notes");
  assert.match((await read.execute({ name: "deck.pdf" })).content, /binary file \(application\/pdf, 1234 bytes\)/);
  const miss = await read.execute({ name: "secret.txt" });
  assert.equal(miss.is_error, true, "another agent's file is not readable");
  const none = await build(makeAgent({ id: "nofiles", tools: [], access: { modules: [], operations: ["read"] } }));
  assert.ok(!none.some((t) => t.name === "list_files"), "no file tools without files");
});
