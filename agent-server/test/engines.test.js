import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore, makeAgent } from "./memoryStore.js";
import { advanceRun, tickWorkflows } from "../src/engines/workflows.js";
import { tickSchedules, tickContinuous } from "../src/engines/scheduler.js";
import { tickEvents } from "../src/engines/events.js";

test("workflow: steps start in dependency order with templating and approval gates", async () => {
  const a = makeAgent(), b = makeAgent({ name: "B" });
  const store = createMemoryStore({ agents: [a, b] });
  const steps = [
    { key: "collect", name: "Collect", agent_id: a.id, instruction: "Collect for {{input.branch}}" },
    { key: "send", name: "Send", agent_id: b.id, instruction: "Send: {{steps.collect.output}}", depends_on: ["collect"], requires_approval: true },
  ];
  const run = await store.insertRun({ workflow_id: "w1", workflow_version: 1, steps_snapshot: steps, input: { branch: "Jaipur" } });

  assert.equal(await advanceRun(run, { store }), "running");
  assert.equal(store._s.tasks.length, 1);
  assert.equal(store._s.tasks[0].instruction, "Collect for Jaipur");
  await advanceRun(run, { store });
  assert.equal(store._s.tasks.length, 1, "idempotent: no duplicate step task");

  Object.assign(store._s.tasks[0], { status: "completed", output: "5 cases" });
  await advanceRun(run, { store });
  const send = store._s.tasks.find((t) => t.workflow_step_key === "send");
  assert.equal(send.status, "awaiting_approval", "gated step waits for a human");
  assert.equal(send.instruction, "Send: 5 cases");
  assert.equal(store._s.approvals[0].kind, "workflow_step");

  Object.assign(send, { status: "completed", output: "sent" });
  assert.equal(await advanceRun(run, { store }), "completed");
  assert.equal(store._s.runs[0].status, "completed");
  assert.ok(store._s.runs[0].finished_at);
});

test("workflow: a failed step fails the run and cancels queued siblings", async () => {
  const a = makeAgent();
  const store = createMemoryStore({ agents: [a] });
  const steps = [
    { key: "x", agent_id: a.id, instruction: "x" },
    { key: "y", agent_id: a.id, instruction: "y" },
  ];
  await store.insertRun({ workflow_id: "w", workflow_version: 1, steps_snapshot: steps });
  await tickWorkflows({ store });
  assert.equal(store._s.tasks.length, 2, "independent steps start in parallel");
  Object.assign(store._s.tasks[0], { status: "failed", error: "boom" });
  await tickWorkflows({ store });
  assert.equal(store._s.runs[0].status, "failed");
  assert.match(store._s.runs[0].error, /x: boom/);
  assert.equal(store._s.tasks[1].status, "cancelled");
});

test("schedules: plan first, fire once when due, never twice", async () => {
  const a = makeAgent();
  const sched = { id: "s1", name: "Morning audit", cron: "30 9 * * 1-6", timezone: "Asia/Kolkata", target_type: "agent", agent_id: a.id, instruction: "Run audit", enabled: true, next_run_at: null };
  const store = createMemoryStore({ agents: [a], schedules: [sched] });
  await tickSchedules({ store, now: new Date("2026-12-15T03:00:00Z") });
  assert.equal(sched.next_run_at, "2026-12-15T04:00:00.000Z");
  assert.equal(store._s.tasks.length, 0, "planning does not fire");

  await tickSchedules({ store, now: new Date("2026-12-15T03:59:00Z") });
  assert.equal(store._s.tasks.length, 0);
  const due = new Date("2026-12-15T04:00:30Z");
  // Two servers ticking at once: the second loses the optimistic claim.
  await Promise.all([tickSchedules({ store, now: due }), tickSchedules({ store, now: due })]);
  assert.equal(store._s.tasks.length, 1);
  assert.equal(store._s.tasks[0].kind, "schedule");
  assert.equal(sched.next_run_at, "2026-12-16T04:00:00.000Z");
});

test("schedules: invalid cron disables the schedule; workflow targets start runs", async () => {
  const store = createMemoryStore({
    workflows: [{ id: "w1", name: "Nightly", version: 2, steps: [{ key: "a", agent_id: "x", instruction: "y" }], enabled: true, archived: false }],
    schedules: [
      { id: "bad", name: "Bad", cron: "61 * * * *", enabled: true, next_run_at: "2026-01-01T00:00:00.000Z", target_type: "agent" },
      { id: "wf", name: "WF", cron: "0 * * * *", timezone: "UTC", enabled: true, next_run_at: "2026-12-15T04:00:00.000Z", target_type: "workflow", workflow_id: "w1" },
    ],
  });
  await tickSchedules({ store, now: new Date("2026-12-15T04:00:10Z") });
  assert.equal(store._s.schedules[0].enabled, false);
  assert.match(store._s.schedules[0].last_status, /Disabled/);
  assert.equal(store._s.runs.length, 1);
  assert.equal(store._s.runs[0].triggered_by, "schedule");
  assert.equal(store._s.runs[0].workflow_version, 2);
});

test("continuous agents get one standing task per interval", async () => {
  const a = makeAgent({ execution_mode: "continuous", trigger_config: { interval_minutes: 30, instruction: "Watch stock" } });
  const paused = makeAgent({ execution_mode: "continuous", status: "paused", trigger_config: { interval_minutes: 30 } });
  const store = createMemoryStore({ agents: [a, paused] });
  await tickContinuous({ store });
  await tickContinuous({ store });
  assert.equal(store._s.tasks.length, 1);
  assert.equal(store._s.tasks[0].instruction, "Watch stock");
  store._s.tasks[0].status = "completed";
  await tickContinuous({ store });
  assert.equal(store._s.tasks.length, 1, "interval not yet elapsed");
});

test("events trigger matching agents and workflows", async () => {
  const listener = makeAgent({ execution_mode: "event", trigger_config: { events: ["booking.*"], filter: { location_id: 4 }, instruction: "Check the booking" } });
  const other = makeAgent({ execution_mode: "event", trigger_config: { events: ["lead.created"] } });
  const store = createMemoryStore({
    agents: [listener, other],
    events: [{ id: 1, event_type: "booking.created", payload: { location_id: 4, booking_id: "B1" } }, { id: 2, event_type: "booking.created", payload: { location_id: 9 } }],
    workflows: [{ id: "w", trigger_type: "event", trigger_config: { events: ["booking.created"] }, enabled: true, archived: false, version: 1, steps: [] }],
  });
  assert.equal(await tickEvents({ store, runnerId: "r" }), 2);
  assert.equal(store._s.tasks.length, 1);
  assert.match(store._s.tasks[0].instruction, /Check the booking[\s\S]*"booking_id": "B1"/);
  assert.equal(store._s.runs.length, 2);
  assert.equal(await tickEvents({ store, runnerId: "r" }), 0, "events are consumed once");
});
