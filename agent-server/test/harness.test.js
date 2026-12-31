import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore, makeAgent, scriptedAdapter } from "./memoryStore.js";
import { runTask, buildSystemPrompt, selectExecutor, estimateTaskFinished } from "../src/harness.js";
import { ProviderError } from "../src/adapters/transcript.js";

function setup({ agents, responses, tools, seed = {} }) {
  const store = createMemoryStore({ agents, ...seed });
  const adapter = scriptedAdapter(responses);
  const deps = {
    store,
    cfg: { env: {} },
    adapters: { claude: adapter, openai: adapter, gemini: adapter },
    engine: () => adapter,
    ...(tools ? { buildTools: async () => tools(store) } : {}),
  };
  return { store, adapter, deps };
}

async function claimAndRun(store, deps, envs = ["techwheels_runner", "crm_native", "switch"]) {
  const [task] = await store.claimTasks("test-runner", envs, 1);
  assert.ok(task, "a task was claimable");
  await runTask(task, deps);
  return store.getTask(task.id);
}

test("chat task replies into the conversation and records usage", async () => {
  const agent = makeAgent();
  const { store, adapter, deps } = setup({ agents: [agent], responses: [{ text: "There are 12 overdue follow-ups." }] });
  store._s.conversations.push({ id: "c1", kind: "group", title: "Sales sync" });
  await store.postMessage({ conversation_id: "c1", sender_type: "human", sender_label: "Owner", body: "How many overdue?" });
  await store.insertTask({ title: "Reply", instruction: "How many overdue?", kind: "chat", agent_id: agent.id, conversation_id: "c1" });
  const t = await claimAndRun(store, deps);
  assert.equal(t.status, "completed");
  assert.equal(t.output, "There are 12 overdue follow-ups.");
  const reply = store._s.messages.at(-1);
  assert.equal(reply.sender_type, "agent");
  assert.equal(reply.sender_label, "Sales Auditor");
  assert.match(adapter.calls[0].transcript[0].text, /\[Owner \(staff\)\] How many overdue\?/);
  assert.match(adapter.calls[0].system, /You are Sales Auditor/);
  assert.equal(store._s.usage.length, 1);
  assert.equal(store._s.usage[0].cost_usd, (1000 * 4 + 100 * 20) / 1e6);
  assert.equal(agent.status, "idle");
});

const sendTool = (executed) => () => [{
  name: "send_whatsapp", description: "send", input_schema: { type: "object", properties: {} }, operation: "external_send",
  summarize: (i) => `Send "${i.text}"`,
  async execute(input) { executed.push(input); return { content: "sent" }; },
}, {
  name: "lookup", description: "read", input_schema: { type: "object", properties: {} }, operation: "read",
  async execute() { return { content: "42 rows" }; },
}];

test("approval pauses the loop, then the approved call runs on resume", async () => {
  const agent = makeAgent({ access: { operations: ["read", "external_send"] } });
  const executed = [];
  const { store, adapter, deps } = setup({
    agents: [agent], tools: sendTool(executed),
    responses: [
      { toolCalls: [{ id: "t1", name: "lookup", input: {} }, { id: "t2", name: "send_whatsapp", input: { text: "Your car is ready" } }] },
      { text: "Done: looked up and sent." },
    ],
  });
  const task = await store.insertTask({ title: "Notify", instruction: "Notify customer", agent_id: agent.id });
  let t = await claimAndRun(store, deps);
  assert.equal(t.status, "awaiting_approval");
  assert.equal(executed.length, 0, "nothing sent before approval");
  assert.equal(store._s.approvals.length, 1);
  assert.equal(store._s.approvals[0].summary, 'Send "Your car is ready"');
  assert.equal(t.attempts, 0, "pausing resets attempts");
  assert.equal(agent.status, "waiting");

  // Human approves (what ai_os_decide_approval does).
  store._s.approvals[0].status = "approved";
  t.status = "queued";
  t = await claimAndRun(store, deps);
  assert.equal(t.status, "completed");
  assert.deepEqual(executed, [{ text: "Your car is ready" }]);
  const toolEntry = adapter.calls[1].transcript.find((e) => e.role === "tool");
  assert.deepEqual(toolEntry.results.map((r) => [r.id, r.content]), [["t1", "42 rows"], ["t2", "sent"]], "results keep call order");
  assert.equal(task.id, t.id);
});

test("rejected approval is returned to the model as a denial", async () => {
  const agent = makeAgent({ access: { operations: ["read", "external_send"] } });
  const executed = [];
  const { store, adapter, deps } = setup({
    agents: [agent], tools: sendTool(executed),
    responses: [{ toolCalls: [{ id: "t1", name: "send_whatsapp", input: { text: "hi" } }] }, { text: "OK, not sent." }],
  });
  await store.insertTask({ title: "Notify", instruction: "x", agent_id: agent.id });
  let t = await claimAndRun(store, deps);
  Object.assign(store._s.approvals[0], { status: "rejected", decision_note: "Wrong customer" });
  t.status = "queued";
  t = await claimAndRun(store, deps);
  assert.equal(t.status, "completed");
  assert.equal(executed.length, 0);
  const denial = adapter.calls[1].transcript.at(-1).results[0];
  assert.equal(denial.is_error, true);
  assert.match(denial.content, /rejected this action: Wrong customer/);
});

test("operations the agent was not granted are refused without running", async () => {
  const agent = makeAgent({ access: { operations: ["read"] } });
  const executed = [];
  const { store, adapter, deps } = setup({
    agents: [agent], tools: sendTool(executed),
    responses: [{ toolCalls: [{ id: "t1", name: "send_whatsapp", input: {} }, { id: "t2", name: "nope", input: {} }] }, { text: "Cannot send." }],
  });
  await store.insertTask({ title: "x", instruction: "x", agent_id: agent.id });
  const t = await claimAndRun(store, deps);
  assert.equal(t.status, "completed");
  assert.equal(executed.length, 0);
  assert.equal(store._s.approvals.length, 0);
  const results = adapter.calls[1].transcript.at(-1).results;
  assert.match(results[0].content, /not granted/);
  assert.match(results[1].content, /Unknown tool/);
});

test("delegation with wait: parent pauses, child runs, parent resumes with the result", async () => {
  const coo = makeAgent({ name: "AI COO", department: "Management" });
  const auditor = makeAgent({ name: "Sales Auditor" });
  coo.access = { operations: ["read", "delegate"] };
  coo.can_delegate_to = [auditor.id];
  const responses = (req) => {
    if (req.agent.id === coo.id) {
      return req.transcript.some((e) => e.role === "tool")
        ? { text: "Summary: auditor found 7 issues." }
        : { toolCalls: [{ id: "d1", name: "delegate_task", input: { agent: "Sales Auditor", title: "Audit Jaipur", instruction: "Find issues", wait_for_result: true } }] };
    }
    return { text: "7 issues found." };
  };
  const { store, deps } = setup({ agents: [coo, auditor], responses });
  const parent = await store.insertTask({ title: "Weekly review", instruction: "Review sales", agent_id: coo.id });
  await claimAndRun(store, deps);
  assert.equal((await store.getTask(parent.id)).status, "waiting");
  const child = store._s.tasks.find((t) => t.parent_task_id === parent.id);
  assert.equal(child.kind, "delegation");
  assert.equal(child.depth, 1);
  assert.equal(child.delegated_by_agent_id, coo.id);

  await claimAndRun(store, deps); // child
  assert.equal((await store.getTask(child.id)).status, "completed");
  assert.equal((await store.getTask(parent.id)).status, "queued", "child completion re-queues the parent");

  const done = await claimAndRun(store, deps);
  assert.equal(done.id, parent.id);
  assert.equal(done.status, "completed");
  assert.equal(done.output, "Summary: auditor found 7 issues.");
});

test("delegation respects allow-list and depth limit", async () => {
  const a = makeAgent({ access: { operations: ["delegate"] } });
  const b = makeAgent({ name: "B" });
  a.can_delegate_to = [b.id];
  const { store, adapter, deps } = setup({
    agents: [a, b], seed: { settings: { max_delegation_depth: 1 } },
    responses: [{ toolCalls: [{ id: "d", name: "delegate_task", input: { agent: "B", title: "t", instruction: "i" } }] }, { text: "ok" }],
  });
  await store.insertTask({ title: "x", instruction: "x", agent_id: a.id, depth: 1 });
  await claimAndRun(store, deps);
  assert.match(adapter.calls[1].transcript.at(-1).results[0].content, /depth limit/);
  assert.equal(store._s.tasks.length, 1, "no child created");
});

test("budget: exhausted agents fail before calling the provider", async () => {
  const agent = makeAgent({ monthly_budget_usd: 1 });
  const { store, adapter, deps } = setup({ agents: [agent], responses: [{ text: "never" }], seed: { usage: [{ agent_id: agent.id, cost_usd: 1.5 }] } });
  await store.insertTask({ title: "x", instruction: "x", agent_id: agent.id });
  const t = await claimAndRun(store, deps);
  assert.equal(t.status, "failed");
  assert.match(t.error, /Monthly budget/);
  assert.equal(adapter.calls.length, 0);
  assert.equal(agent.status, "error");
});

test("retryable provider errors re-queue with back-off; permanent ones fail", async () => {
  const agent = makeAgent();
  const { store, deps } = setup({ agents: [agent], responses: [new ProviderError("overloaded", { retryable: true }), new ProviderError("bad request")] });
  await store.insertTask({ title: "x", instruction: "x", agent_id: agent.id });
  let t = await claimAndRun(store, deps);
  assert.equal(t.status, "queued");
  assert.ok(new Date(t.not_before) > new Date());
  t.not_before = null;
  t = await claimAndRun(store, deps);
  assert.equal(t.status, "failed");
  assert.equal(t.error, "bad request");
});

test("turn limit stops runaway loops", async () => {
  const agent = makeAgent({ max_turns: 2 });
  const tools = () => [{ name: "lookup", description: "", input_schema: { type: "object" }, operation: "read", async execute() { return { content: "x" }; } }];
  const { store, adapter, deps } = setup({ agents: [agent], tools, responses: () => ({ toolCalls: [{ id: crypto.randomUUID(), name: "lookup", input: {} }] }) });
  await store.insertTask({ title: "x", instruction: "x", agent_id: agent.id });
  const t = await claimAndRun(store, deps);
  assert.equal(t.status, "failed");
  assert.match(t.error, /2 turns/);
  assert.equal(adapter.calls.length, 2);
});

test("failures in a conversation post a system notice", async () => {
  const agent = makeAgent();
  const { store, deps } = setup({ agents: [agent], responses: [new ProviderError("ANTHROPIC_API_KEY is not configured")] });
  store._s.conversations.push({ id: "c1", kind: "direct", title: "DM" });
  await store.insertTask({ title: "Reply", instruction: "hi", kind: "chat", agent_id: agent.id, conversation_id: "c1" });
  await claimAndRun(store, deps);
  const m = store._s.messages.at(-1);
  assert.equal(m.sender_type, "system");
  assert.match(m.body, /could not finish/);
});

test("cancelled tasks are not overwritten by a finishing run", async () => {
  const agent = makeAgent();
  const { store, deps } = setup({ agents: [agent], responses: [{ text: "late answer" }] });
  await store.insertTask({ title: "x", instruction: "x", agent_id: agent.id });
  const [task] = await store.claimTasks("r", ["techwheels_runner"], 1);
  store._s.tasks[0].status = "cancelled"; // user cancelled while running
  await runTask(task, deps);
  assert.equal(store._s.tasks[0].status, "cancelled");
  assert.equal(store._s.tasks[0].output, undefined);
});

test("empty text with no prior tools fails instead of completing", async () => {
  const agent = makeAgent();
  const { store, deps } = setup({
    agents: [agent],
    responses: [{ text: "" }],
  });
  await store.insertTask({ title: "t", instruction: "Say hello.", agent_id: agent.id });
  const task = await claimAndRun(store, deps);
  assert.equal(task.status, "failed");
  assert.match(task.error, /empty response/);
});

test("empty text after tools nudges the model instead of completing", async () => {
  const agent = makeAgent({ max_turns: 8 });
  const lookup = { name: "lookup", description: "Look up", input_schema: { type: "object", properties: {} }, execute: async () => ({ content: "value=42" }) };
  const { store, deps } = setup({
    agents: [agent],
    responses: [
      { toolCalls: [{ id: "tc1", name: "lookup", input: {} }] },
      { text: "   " },
      { text: "The value is 42." },
    ],
    tools: () => [lookup],
  });
  await store.insertTask({ title: "t", instruction: "Look up and report.", agent_id: agent.id });
  const task = await claimAndRun(store, deps);
  assert.equal(task.status, "completed");
  assert.equal(task.output, "The value is 42.");
});

test("executor selection routes environments and providers", () => {
  const deps = { adapters: { claude: "C", openai: "O", gemini: "G" }, engine: (o) => ({ engine: o }), cfg: { switchUrl: "https://switch.example", switchToken: "tok", env: { AI_OS_SECRET_CUR: "s3", AI_OS_SECRET_HOSTS: JSON.stringify({ AI_OS_SECRET_CUR: ["cursor.example"] }) } } };
  assert.equal(selectExecutor(makeAgent(), deps).adapter, "C");
  assert.equal(selectExecutor(makeAgent({ provider: "Codex" }), deps).adapter, "O");
  assert.equal(selectExecutor(makeAgent({ provider: "Gemini" }), deps).adapter, "G");
  assert.deepEqual(selectExecutor(makeAgent({ provider: "CRM Native" }), deps), { native: true });
  assert.equal(selectExecutor(makeAgent({ execution_environment: "switch" }), deps).adapter.engine.label, "Switch");
  const cur = selectExecutor(makeAgent({ provider: "Cursor", engine_config: { endpoint_url: "https://cursor.example", secret_env: "AI_OS_SECRET_CUR" } }), deps);
  assert.equal(cur.adapter.engine.token, "s3");
  assert.throws(() => selectExecutor(makeAgent({ provider: "Custom", engine_config: { endpoint_url: "https://cursor.example", secret_env: "SUPABASE_SERVICE_ROLE_KEY" } }), deps), /AI_OS_SECRET_/);
  // Secret bound to cursor.example cannot be sent elsewhere; engine hosts follow the org allow-list.
  assert.throws(() => selectExecutor(makeAgent({ provider: "Cursor", engine_config: { endpoint_url: "https://attacker.example", secret_env: "AI_OS_SECRET_CUR" } }), deps), /may not be sent to attacker\.example/);
  assert.throws(() => selectExecutor(makeAgent({ provider: "Cursor", engine_config: { endpoint_url: "https://cursor.example", secret_env: "AI_OS_SECRET_CUR" } }), deps, { allowed_engine_hosts: ["other.example"] }), /not in the organisation's allowed engine hosts/);
  assert.equal(selectExecutor(makeAgent({ provider: "Cursor", engine_config: { endpoint_url: "https://cursor.example", secret_env: "AI_OS_SECRET_CUR" } }), deps, { allowed_engine_hosts: ["cursor.example"] }).adapter.engine.token, "s3");
  assert.throws(() => selectExecutor(makeAgent({ provider: "Cursor", engine_config: { endpoint_url: "http://cursor.example" } }), deps), /https/);
  const inference = { name: "inference" };
  const hostDeps = { adapters: { claude: "C", self_hosted: inference }, cliAdapter: "CLI", cfg: deps.cfg };
  assert.equal(selectExecutor(makeAgent({ provider: "Self-Hosted AI / Ollama", execution_environment: "agent_host" }), hostDeps).adapter, inference);
  assert.throws(() => selectExecutor(makeAgent({ provider: "Self-Hosted AI / Ollama", execution_environment: "agent_host" }), { cliAdapter: "CLI", adapters: {}, cfg: {} }), /gateway/);
});

test("system prompt states scope, approvals and knowledge", () => {
  const agent = makeAgent({ access: { branches: [3, 4], operations: ["read", "external_send"] } });
  const p = buildSystemPrompt(agent, { data_policy: "Be careful." }, [{ title: "SOP", kind: "sop", scope: "global", content: "Call within 24h" }], new Date("2026-12-15T06:00:00Z"));
  assert.match(p, /Data scope: 3, 4/);
  assert.match(p, /pause for human approval before they run: external_send/);
  assert.match(p, /### SOP \(sop\)\nCall within 24h/);
  assert.match(p, /Tuesday, 15 December 2026/);
});

test("estimate task nudges until save_estimate_draft or estimate_needs_staff", async () => {
  const agent = makeAgent({ max_turns: 8 });
  const { store, deps } = setup({
    agents: [agent],
    responses: [
      { text: "I will read the photos and draft the estimate next." },
      { text: "Still planning the lines." },
      { text: "Still planning." },
      { text: "Still planning." },
    ],
  });
  await store.insertTask({
    title: "Estimate: RJ00XX0000",
    instruction: "Make the estimate.",
    agent_id: agent.id,
    input: { bodyshop_estimate_id: 7, repair_card_id: 1, subject: "estimate:1:1" },
  });
  const task = await claimAndRun(store, deps);
  assert.equal(task.status, "queued", "a new start by itself, with what is known");
  assert.match(task.error, /save_estimate_draft|estimate_needs_staff/);
  Object.assign(task, { status: "running", state: { ...task.state, deferrals: 3 } });
  await runTask(task, { ...deps, engine: () => scriptedAdapter([1, 2, 3, 4].map(() => ({ text: "Planning." }))), adapters: Object.fromEntries(["claude", "openai", "gemini"].map((k) => [k, scriptedAdapter([1, 2, 3, 4].map(() => ({ text: "Planning." })))])) });
  assert.equal((await store.getTask(task.id)).status, "failed", "not for ever: then a person is told");
  const saved = (is_error) => estimateTaskFinished({ input: { bodyshop_estimate_id: 7 } }, [{ role: "assistant", tool_calls: [{ name: "save_estimate_draft" }] }, { role: "tool", results: [{ name: "save_estimate_draft", content: "x", is_error }] }]);
  assert.ok(saved(false));
  assert.ok(!saved(true), "a save that was refused is not a finished estimate");
});

test("read-only task: actions that need approval or write are refused, never proposed", async () => {
  const agent = makeAgent({ access: { operations: ["read", "external_send"] } });
  const executed = [];
  const { store, adapter, deps } = setup({
    agents: [agent], tools: sendTool(executed),
    responses: [
      { toolCalls: [{ id: "t1", name: "lookup", input: {} }, { id: "t2", name: "send_whatsapp", input: { text: "Hi" } }] },
      { text: "Looked up; sending needs a supervised task." },
    ],
  });
  await store.insertTask({ title: "Pre-check", instruction: "Check only", agent_id: agent.id, input: { read_only: true } });
  const t = await claimAndRun(store, deps);
  assert.equal(t.status, "completed");
  assert.equal(executed.length, 0);
  assert.equal(store._s.approvals.length, 0, "nothing was put up for approval");
  const results = adapter.calls[1].transcript.find((e) => e.role === "tool").results;
  assert.equal(results[0].content, "42 rows");
  assert.match(results[1].content, /read-only task, so this was not done: Send "Hi"/);
  assert.ok(store._s.activity.some((a) => a.action === "tool.refused_read_only"));
  assert.match(adapter.calls[0].transcript[0].text, /^READ-ONLY TASK/);
});
