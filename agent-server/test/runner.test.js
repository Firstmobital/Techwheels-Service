import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore, makeAgent, scriptedAdapter } from "./memoryStore.js";
import { runTask } from "../src/harness.js";
import { createServer } from "../src/index.js";

const lookupTool = () => [{
  name: "lookup", description: "read", input_schema: { type: "object", properties: {} }, operation: "read",
  async execute() { return { content: "42 rows" }; },
}];

test("a task near the host time limit yields with its progress and does not spend an attempt", async () => {
  const agent = makeAgent();
  const store = createMemoryStore({ agents: [agent] });
  const adapter = scriptedAdapter([
    { text: "", toolCalls: [{ id: "c1", name: "lookup", input: {} }] },
    { text: "Done: 42 rows." },
  ]);
  const cfg = { env: {}, minTurnMs: 45_000 };
  const deps = { store, cfg, adapters: { claude: adapter }, engine: () => adapter, buildTools: async () => lookupTool() };
  await store.insertTask({ title: "Count", instruction: "count", agent_id: agent.id });

  // First run: one turn fits, then the host budget is nearly used up.
  const [t1] = await store.claimTasks("edge", ["techwheels_runner"], 1);
  await runTask(t1, { ...deps, yieldAt: Date.now() + 10_000 });
  let t = await store.getTask(t1.id);
  assert.equal(t.status, "queued");
  assert.equal(t.attempts, 0, "yield returns the attempt");
  assert.equal(t.state.turns, 1);
  assert.equal(t.state.transcript.at(-1).role, "tool", "tool result kept for the next run");
  assert.ok(t.state.elapsed_ms >= 0);

  // Second run on another invocation finishes without repeating the tool call.
  const [t2] = await store.claimTasks("edge", ["techwheels_runner"], 1);
  await runTask(t2, { ...deps, yieldAt: Date.now() + 120_000 });
  t = await store.getTask(t1.id);
  assert.equal(t.status, "completed");
  assert.equal(t.output, "Done: 42 rows.");
  assert.equal(adapter.calls.length, 2);
});

test("an aborted model call caused by the host budget yields instead of failing", async () => {
  const agent = makeAgent();
  const store = createMemoryStore({ agents: [agent] });
  const slow = { name: "slow", calls: [], async complete({ signal }) {
    this.calls.push(1);
    const keep = setTimeout(() => {}, 10_000); // AbortSignal.timeout timers do not keep Node alive
    await new Promise((_, rej) => signal.addEventListener("abort", () => { clearTimeout(keep); rej(new Error("aborted")); }));
  } };
  const deps = { store, cfg: { env: {}, minTurnMs: 0 }, adapters: { claude: slow }, engine: () => slow, buildTools: async () => [] };
  await store.insertTask({ title: "Slow", instruction: "x", agent_id: agent.id });
  const [t1] = await store.claimTasks("edge", ["techwheels_runner"], 1);
  await runTask(t1, { ...deps, yieldAt: Date.now() + 1500 });
  const t = await store.getTask(t1.id);
  assert.equal(t.status, "queued");
  assert.equal(t.attempts, 0);
});

test("runOnce does housekeeping and drains the queue within its budget", async () => {
  const agent = makeAgent();
  const store = createMemoryStore({ agents: [agent] });
  const adapter = scriptedAdapter([{ text: "one" }, { text: "two" }]);
  await store.insertTask({ title: "A", instruction: "a", agent_id: agent.id });
  await store.insertTask({ title: "B", instruction: "b", agent_id: agent.id });
  const cfg = { env: {}, runnerId: "supabase-edge", runnerKind: "techwheels_runner", environments: ["techwheels_runner"], concurrency: 2, staleSeconds: 120, minTurnMs: 1000, mode: "edge" };
  const server = createServer(cfg, store, { adapters: { claude: adapter } });
  const report = await server.runOnce({ budgetMs: 30_000 });
  assert.equal(report.claimed, 2);
  assert.equal(report.completed, 2);
  assert.deepEqual(report.errors, []);
  assert.equal(store._s.runners.at(-1)?.capabilities?.mode ?? store._s.runners[0].capabilities.mode, "edge");
});

test("runOnce does nothing while the execution kill switch is off", async () => {
  const agent = makeAgent();
  const store = createMemoryStore({ agents: [agent], settings: { execution_enabled: false } });
  await store.insertTask({ title: "Hello", instruction: "hi", agent_id: agent.id });
  const server = createServer({ env: {}, runnerId: "edge", runnerKind: "techwheels_runner", environments: ["techwheels_runner"], concurrency: 1, staleSeconds: 120, minTurnMs: 1000 },
    store, { adapters: { claude: scriptedAdapter([{ text: "never" }]) } });
  const report = await server.runOnce({ budgetMs: 5000 });
  assert.equal(report.disabled, true);
  assert.equal(report.claimed, 0);
  assert.equal((await store.getTask(store._s.tasks[0].id)).status, "queued");
});
