// A live booking run on a CLI gets more tool steps, and a run that hits its
// step limit only after the final check and CRM write-back is completed, not
// failed (nothing must be booked again).
import "./scopedTables.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore, makeAgent } from "./memoryStore.js";
import { runTask, completedBooking } from "../src/harness.js";
import { ProviderError } from "../src/adapters/transcript.js";
import { LIVE_BOOKING_CLI_TURNS, isStepLimitError } from "../src/stepLimit.js";
import { isProviderLimitError } from "../src/providerLimit.js";
import { createCliAdapter } from "../src/runtimes/accounts.js";

const SUBJECT = "opty:5-9XIR2JQ5";
const AGENT = makeAgent({
  name: "Booking PV Jagatpura", execution_environment: "agent_host", provider_account_id: "acct-1", max_turns: 50, timeout_seconds: 600,
  access: { operations: ["read", "browser_act", "db_write"], workflow_authorization: { enabled: true, workflow: "PV booking", recovery: { enabled: true } } },
});
const LIVE_INPUT = { live: true, supervised: true, subject: SUBJECT, watch: { scope: "pv_booking_queue", table: "booking_temp", row_key: "8627" } };

function progress(taskId, { finalOk = true, writeback = true, finalTask = taskId, wbTask = taskId } = {}) {
  return { agent_id: AGENT.id, subject: SUBJECT, status: writeback ? "completed" : "in_progress", resumes: 0, steps: {
    sales_order: { status: "done", value: "SO-TstDlr-2627-001632", task_id: taskId },
    final_check: { ok: finalOk, status: finalOk ? "passed" : "failed", task_id: finalTask,
      dms: { so_no: "SO-TstDlr-2627-001632", receipt: "TstDlr-RCT-2627-001634", payment_mode: "Cash", payment_type: "Booking", payment_total: "51000" } },
    ...(writeback ? { crm_writeback: { status: "done", values: { crm_so_no: "SO-TstDlr-2627-001632" }, task_id: wbTask } } : {}),
  } };
}

async function run({ input = LIVE_INPUT, progressFor, authorised = true, error = "Claude Code: Reached maximum number of turns (50)" } = {}) {
  const store = createMemoryStore({ agents: [structuredClone(AGENT)], accounts: [{ id: "acct-1", host_id: "h1", runtime: "claude_code", status: "connected", label: "Claude" }] });
  const task = await store.insertTask({ title: `AUTO: ${SUBJECT}`, instruction: "Book it", agent_id: AGENT.id, input });
  if (authorised) store._s.liveAuthorizations.push({ task_id: task.id, agent_id: AGENT.id, subject: SUBJECT, row_key: "8627", source: "auto", authorization: {} });
  if (progressFor) store._s.progress.push(progressFor(task.id));
  const seen = [];
  const cliAdapter = {
    name: "cli", liveTools: true,
    async complete(req) {
      seen.push(req.maxTurns);
      const limit = isProviderLimitError(error);
      const e = new ProviderError(error, { retryable: limit });
      if (isStepLimitError(error)) e.stepLimit = true;
      if (limit) e.providerLimit = true;
      throw e;
    },
  };
  const [claimed] = await store.claimTasks("r", ["agent_host"], 1, "h1");
  await runTask(claimed, { store, cfg: { env: {} }, cliAdapter, buildTools: async () => [] });
  return { task: await store.getTask(task.id), seen, agent: store._s.agents[0] };
}

test("recognises the CLIs' step-limit messages", () => {
  assert.ok(isStepLimitError("Claude Code: Reached maximum number of turns (50)"));
  assert.ok(isStepLimitError("error_max_turns"));
  assert.ok(!isStepLimitError("Claude Code: rate limited"));
});

test("an authorised live booking run gets the booking step limit; other tasks keep the agent's", async () => {
  const live = await run({ progressFor: (id) => progress(id) });
  assert.deepEqual(live.seen, [LIVE_BOOKING_CLI_TURNS]);
  const chat = await run({ input: {}, authorised: false });
  assert.deepEqual(chat.seen, [undefined], "the adapter falls back to the agent's own max_turns");
  const unapproved = await run({ authorised: false });
  assert.deepEqual(unapproved.seen, [undefined], "a task's own input never grants the larger limit");
});

test("step limit after a passed final check and write-back in this run: completed, not failed", async () => {
  const { task, agent } = await run({ progressFor: (id) => progress(id) });
  assert.equal(task.status, "completed");
  assert.equal(task.error, null);
  assert.match(task.output, /SO-TstDlr-2627-001632/);
  assert.match(task.output, /TstDlr-RCT-2627-001634/);
  assert.match(task.output, /Do not run this booking again/);
  assert.equal(agent.status, "idle");
});

test("step limit before the booking finished stays failed, with a no-blind-retry note", async () => {
  for (const p of [
    (id) => progress(id, { writeback: false }),
    (id) => progress(id, { finalOk: false }),
    (id) => progress(id, { finalTask: "earlier-task", wbTask: "earlier-task" }), // done by another run
    null,
  ]) {
    const { task, agent } = await run({ progressFor: p });
    assert.equal(task.status, "failed");
    assert.match(task.error, /maximum number of turns/);
    assert.match(task.error, /Do not start it again blindly/);
    assert.equal(agent.status, "error");
  }
});

test("provider limit errors re-queue without failing the task", async () => {
  const { task, agent } = await run({ progressFor: (id) => progress(id), error: "Claude Code: You've hit your weekly limit - resets 12pm (UTC)" });
  assert.equal(task.status, "queued");
  assert.ok(task.not_before);
  assert.equal(agent.status, "waiting");
});

test("completedBooking needs this task's final check and write-back", async () => {
  const store = createMemoryStore({});
  store._s.progress.push(progress("t1"));
  assert.match((await completedBooking(store, AGENT.id, "t1", SUBJECT)).summary, /Sales Order SO-TstDlr-2627-001632; receipt TstDlr-RCT-2627-001634; Cash, Booking, Rs.51000; final check passed; CRM updated \(crm_so_no = SO-TstDlr-2627-001632\)/);
  assert.equal(await completedBooking(store, AGENT.id, "t2", SUBJECT), null);
});

test("CLI adapter: the harness's maxTurns overrides the agent's, and step-limit errors are flagged", async () => {
  const account = { id: "a1", host_id: "h1", status: "connected", runtime: "claude_code", label: "Claude", auth_method: "subscription" };
  const turns = [];
  const host = { hostId: "h1", runTurn: async (_a, o) => { turns.push(o.maxTurns); if (turns.length === 3) throw new Error("Claude Code: Reached maximum number of turns (90)"); return { text: "ok" }; } };
  const adapter = createCliAdapter({ host, store: { getAccount: async () => account, defaultAccount: async () => account } });
  const agent = { ...AGENT, provider: "Claude Code", provider_account_id: "a1" };
  await adapter.complete({ agent, transcript: [{ role: "user", text: "hi" }] });
  await adapter.complete({ agent, transcript: [{ role: "user", text: "hi" }], maxTurns: LIVE_BOOKING_CLI_TURNS });
  await assert.rejects(adapter.complete({ agent, transcript: [{ role: "user", text: "hi" }], maxTurns: LIVE_BOOKING_CLI_TURNS }), (e) => e.stepLimit === true);
  assert.deepEqual(turns, [50, 90, 90]);
});
