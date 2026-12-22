import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore, makeAgent, scriptedAdapter } from "./memoryStore.js";
import { runTask } from "../src/harness.js";
import { tickSchedules } from "../src/engines/scheduler.js";
import { runProcess } from "../src/runtimes/host.js";

test("cancelling a task aborts the model call in flight instead of waiting for the turn", async () => {
  const agent = makeAgent();
  const store = createMemoryStore({ agents: [agent] });
  const t = await store.insertTask({ title: "Long job", instruction: "think", kind: "manual", agent_id: agent.id });
  const [task] = await store.claimTasks("r1", ["techwheels_runner"], 1);
  let sawAbort = false;
  const adapter = {
    complete: ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => { sawAbort = true; reject(new Error("aborted")); }, { once: true });
    }),
  };
  setTimeout(() => store.updateTask(t.id, { status: "cancelled" }), 50);
  const started = Date.now();
  const keepAlive = setInterval(() => {}, 1000); // the watcher's timer is unref'd, like on a real server
  await runTask(task, { store, cfg: { env: {}, cancelPollMs: 20 }, adapters: { claude: adapter }, engine: () => adapter });
  clearInterval(keepAlive);
  assert.ok(sawAbort, "the adapter saw the abort");
  assert.ok(Date.now() - started < 2000, "stopped promptly");
  assert.equal((await store.getTask(t.id)).status, "cancelled");
  assert.ok(store._s.activity.some((a) => a.action === "task.abandoned"));
});

test("a finished task keeps its working log in result.log", async () => {
  const agent = makeAgent();
  const store = createMemoryStore({ agents: [agent] });
  await store.insertTask({ title: "Lookup", instruction: "count", kind: "manual", agent_id: agent.id });
  const [task] = await store.claimTasks("r1", ["techwheels_runner"], 1);
  const tools = () => [{ name: "lookup", description: "read", input_schema: { type: "object", properties: {} }, operation: "read", async execute() { return { content: "42 rows" }; } }];
  const adapter = scriptedAdapter([{ toolCalls: [{ id: "c1", name: "lookup", input: { q: "x" } }], stop: "tool_use" }, { text: "There are 42." }]);
  await runTask(task, { store, cfg: { env: {} }, adapters: { claude: adapter }, engine: () => adapter, buildTools: async () => tools() });
  const done = await store.getTask(task.id);
  assert.equal(done.status, "completed");
  assert.equal(done.state, null);
  assert.ok(Array.isArray(done.result.log) && done.result.log.length >= 2);
  assert.ok(done.result.log.some((e) => e.tool_calls?.[0]?.name === "lookup"));
  assert.ok(done.result.log.some((e) => e.results?.[0]?.content === "42 rows"));
  assert.ok(Number.isFinite(done.result.turns));
});

test("a paused agent's schedule is skipped, not queued for later", async () => {
  const agent = makeAgent({ status: "paused" });
  const sched = { id: "s1", name: "Morning", cron: "30 9 * * *", timezone: "Asia/Kolkata", target_type: "agent", agent_id: agent.id, instruction: "Go", enabled: true, next_run_at: "2026-12-15T04:00:00.000Z" };
  const store = createMemoryStore({ agents: [agent], schedules: [sched] });
  await tickSchedules({ store, now: new Date("2026-12-15T04:00:30Z") });
  assert.equal(store._s.tasks.length, 0);
  assert.equal(sched.last_status, "skipped: agent paused");
  assert.equal(sched.next_run_at, "2026-12-16T04:00:00.000Z");
});

test("runProcess kills the process group when its signal aborts", async () => {
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 100);
  const started = Date.now();
  const r = await runProcess("sh", ["-c", "sleep 30"], { env: { PATH: process.env.PATH }, timeoutMs: 20_000, signal: ctl.signal });
  assert.equal(r.aborted, true);
  assert.ok(Date.now() - started < 3000);
});
