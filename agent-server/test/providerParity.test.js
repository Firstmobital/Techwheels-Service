// Every AI provider must run an employee's task the same way (DBL-0378). A new provider, or a new version of one, has to
// pass this before it may do work: normal working mode, arguments as the tools need them, slow tools, one call at a
// time, memory between turns, and an end that is judged by what was saved.
import test from "node:test";
import assert from "node:assert/strict";
import { PROFILES } from "../src/runtimes/profiles.js";
import { createCallQueue } from "../src/runtimes/toolBridge.js";
import { shapeInput } from "../src/toolInput.js";
import { transcriptPrompt } from "../src/runtimes/accounts.js";
import { createMemoryStore, makeAgent } from "./memoryStore.js";
import { runTask } from "../src/harness.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const mcp = { name: "techwheels", command: "node", args: ["/app/mcpStdio.js"], env: {}, dir: "/tmp/ws" };
const TOOL_TIME = /timeout|TIMEOUT|900/;

for (const [name, p] of Object.entries(PROFILES)) {
  test(`${name}: works on a task (no planning or ask mode) and survives a slow tool`, () => {
    const t = p.turn({ prompt: "go", system: "sys", model: "m", mode: "chat", maxTurns: 5, workspace: "/tmp/ws", mcp });
    const { args, env = {}, files = [] } = Array.isArray(t) ? { args: t } : t;
    const mode = args.map((a, i) => (/^--(permission-)?mode$/.test(a) ? args[i + 1] : /^--(permission-)?mode=/.test(a) ? a.split("=")[1] : null)).filter(Boolean);
    assert.ok(!mode.some((m) => /^(plan|ask)$/.test(m)), `${name} runs in the read-only mode ${mode}`);
    const limit = p.toolCallLimitMs;
    assert.ok(limit ? limit <= 55_000 : TOOL_TIME.test(JSON.stringify([args, env, files])), `${name}: a tool may take minutes. Set its tool time, or toolCallLimitMs`);
    if (p.canResume) {
      const r = p.turn({ prompt: "more", system: "sys", mode: "chat", workspace: "/tmp/ws", mcp, resume: "chat-1" });
      assert.ok(r.args.includes("chat-1") && r.args.at(-1) === "more", "goes on in the same chat, with only what is new");
    }
  });
}

test("arguments: text that holds a list or number is read as one; anything else is told and nothing runs", () => {
  const schema = { type: "object", properties: { lines: { type: "array", items: { type: "object", properties: { qty: { type: "number" }, rate: { type: ["number", "null"] }, part_no: { type: ["string", "null"] } }, required: ["qty", "rate"] } }, note: { type: "string" } }, required: ["lines", "note"] };
  assert.deepEqual(shapeInput(schema, { lines: '[{"qty":"2","rate":null,"part_no":"5424"}]', note: "n" }), { input: { lines: [{ qty: 2, rate: null, part_no: "5424" }], note: "n" }, problem: null });
  assert.deepEqual(shapeInput(schema, { lines: [{ qty: 1 }], note: "n" }).input.lines, [{ qty: 1, rate: null }]);
  assert.match(shapeInput(schema, { lines: "all of them", note: "n" }).problem, /lines must be array, not string/);
  assert.match(shapeInput(schema, { note: "n" }).problem, /lines is missing/);
  assert.deepEqual(shapeInput({ type: "object", properties: { words: { type: "array", items: { type: "string" } } } }, { words: "BUMPER" }).input, { words: ["BUMPER"] });
  assert.deepEqual(shapeInput({ type: "object", properties: { url: { type: "string" } } }, { url: null }).input, {});
  assert.equal(shapeInput({ type: "object", properties: { part_no: { type: "string" } } }, { part_no: "0012" }).input.part_no, "0012");
});

test("tool calls run one at a time; the same open question is asked once; a slow one is collected with a ticket", async () => {
  let running = 0, most = 0;
  const ran = [];
  const q = createCallQueue({ callLimitMs: 40, callTool: async (n, i) => { ran.push(i.q); running++; most = Math.max(most, running); await wait(i.ms); running--; return { content: `answer ${i.q}` }; } });
  const [a, b, c] = await Promise.all([q.call("look", { q: 1, ms: 5 }), q.call("look", { q: 2, ms: 5 }), q.call("look", { ms: 5, q: 1 })]);
  assert.deepEqual([a.content, b.content, c.content], ["answer 1", "answer 2", "answer 1"]);
  assert.equal(most, 1); assert.deepEqual(ran, [1, 2]);
  const slow = await q.call("look", { q: 3, ms: 90 });
  assert.match(slow.content, /STILL WORKING.*ticket "3"/); assert.ok(!slow.is_error);
  assert.match((await q.call("look", { q: 3, ms: 90 })).content, /STILL WORKING|answer 3/); // asked again: joined, not started twice
  let out;
  for (let i = 0; i < 6 && !/answer/.test(out?.content || ""); i++) out = await q.call("wait_for_result", { ticket: "3" });
  assert.equal(out.content, "answer 3"); assert.deepEqual(ran, [1, 2, 3]);
  const last = q.call("look", { q: 4, ms: 30 }), never = q.call("look", { q: 5, ms: 1 });
  await wait(5); await q.close();
  assert.equal((await last).content, "answer 4"); assert.equal((await never).is_error, true);
  assert.deepEqual(ran, [1, 2, 3, 4], "nothing starts after the turn");
});

test("a fresh turn knows what was looked up: the newest results in full, the task always", () => {
  const big = (c) => c.repeat(12_000);
  const t = [{ role: "user", text: "THE TASK" }, ...["a", "b", "c", "d", "e", "f", "g", "h", "i"].map((c) => ({ role: "tool", results: [{ name: "look", content: big(c) }] })), { role: "user", text: "go on" }];
  const p = transcriptPrompt(t);
  assert.ok(p.startsWith("[User]\nTHE TASK")); assert.ok(p.includes(big("i"))); assert.ok(p.includes("[User]\ngo on")); assert.ok(p.length <= 91_000);
});

// A CLI stand-in: each turn is a function that may call tools.
function cli(turns) {
  const seen = [];
  return { seen, liveTools: true, async complete(a) { seen.push(a); const t = turns.shift(); const text = await t(a.callTool, a); return { text: text || "", toolCalls: [], stop: "end", usage: { cost_usd: 0 }, model: "m", session: { id: "chat-1", account: "acc" } }; } };
}
async function estimate(turns, tools, agentExtra = {}) {
  const agent = makeAgent({ provider: "Cursor", execution_environment: "agent_host", max_turns: 10, ...agentExtra });
  const store = createMemoryStore({ agents: [agent] });
  await store.insertTask({ title: "Estimate", instruction: "Make it.", agent_id: agent.id, input: { bodyshop_estimate_id: 7 } });
  const [task] = await store.claimTasks("r", ["agent_host"], 1, "h").then((t) => (t.length ? t : store._s.tasks));
  Object.assign(store._s.tasks[0], { status: "running" });
  const cliAdapter = cli(turns);
  await runTask(store._s.tasks[0], { store, cfg: { env: {} }, cliAdapter, buildTools: async () => tools });
  return { store, task: await store.getTask(task.id), seen: cliAdapter.seen };
}
const save = (log) => ({ name: "save_estimate_draft", description: "s", operation: null, input_schema: { type: "object", properties: { lines: { type: "array" } }, required: ["lines"] }, async execute(i) { log.push(i.lines); return i.lines.length > 1 ? { content: "Saved as a draft.", final: true } : { content: "Not saved.", is_error: true }; } });

test("a refused save is not the end; a good save is, and nothing runs after it", async () => {
  const log = [];
  const { task, seen } = await estimate([
    async (call) => { await call("save_estimate_draft", { lines: "[1]" }); return "done"; },
    async (call) => { await call("save_estimate_draft", { lines: "[1,2]" }); assert.equal((await call("save_estimate_draft", { lines: [1, 2, 3] })).is_error, true); return "done"; },
  ], [save(log)]);
  assert.equal(task.status, "completed"); assert.match(task.output, /Saved as a draft/);
  assert.deepEqual(log, [[1], [1, 2]]);
  assert.equal(seen[1].session.id, "chat-1");
  assert.match(seen[1].transcript.slice(seen[1].session.upto)[0].text, /not finished/, "the same chat gets only the reminder");
});

test("a turn that breaks after the save is still a finished estimate", async () => {
  const { task } = await estimate([async (call) => { await call("save_estimate_draft", { lines: [1, 2] }); throw new Error("the CLI returned no result"); }], [save([])]);
  assert.equal(task.status, "completed");
});

test("the DMS login is in use: the estimate keeps its work and goes on by itself later, a limited number of times", async () => {
  const look = { name: "look", description: "l", operation: null, input_schema: { type: "object", properties: {} }, execute: async () => ({ content: "in use", is_error: true, later: "This login is in use." }) };
  const { store, task } = await estimate([async (call) => { await call("look", {}); assert.match((await call("look", {})).content, /goes on with this task by itself later/); return "waiting"; }], [look, save([])]);
  assert.equal(task.status, "queued"); assert.ok(Date.parse(task.not_before) > Date.now()); assert.equal(task.state.deferrals, 1);
  assert.ok(task.state.transcript.some((e) => e.role === "tool"));
  Object.assign(task, { status: "running", state: { ...task.state, deferrals: 10 } });
  await runTask(task, { store, cfg: { env: {} }, buildTools: async () => [look, save([])], cliAdapter: cli([async (call) => { await call("look", {}); return "waiting"; }]) });
  assert.equal((await store.getTask(task.id)).status, "failed", "then a person is asked");
});

test("reminders count only while nothing moves, and the provider's step limit does not end a task that moves on", async () => {
  const log = [];
  const step = Object.assign(new Error("reached the step limit"), { stepLimit: true });
  const look = { name: "look", description: "l", operation: null, input_schema: { type: "object", properties: {} }, execute: async () => ({ content: "row" }) };
  const busy = async (call) => { await call("look", {}); return "planning"; };
  const { task } = await estimate([busy, busy, busy, busy, busy, async (call) => { await call("look", {}); throw step; }, async (call) => { await call("save_estimate_draft", { lines: [1, 2] }); return "ok"; }], [look, save(log)]);
  assert.equal(task.status, "completed"); assert.equal(log.length, 1);
});
