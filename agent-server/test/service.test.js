// Service CRM: catalog planner with branch names, CRM actions and native procedures.
import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore, makeAgent, scriptedAdapter } from "./memoryStore.js";
import { runTask } from "../src/harness.js";
import { CRM_CATALOG, branchEmbed, planCrmQuery, runCrmQuery, crmToolSchema, auditModules, planCrmAudit } from "../src/tools/crm.js";
import { buildToolset, crmActionTool } from "../src/tools/index.js";
import { DEFAULT_SCOPE_TABLES, READONLY_SCOPE_TABLES, CORRECTION_TABLES } from "../src/tools/dataScope.js";
import { NATIVE_PROCEDURES } from "../src/engines/crmNative.js";
import { AUDIT_MODULES, checkCrmAction, crmActionOutcome, isCrmActionApproval, summarizeRpcResult, validateArgs } from "../../src/lib/aiOs/crmActions.js";
import { CRM_MODULES, PROVIDERS } from "../../src/lib/aiOs/constants.js";

const reader = (modules, branches = [], extra = {}) => ({ access: { modules, branches, operations: ["read"], ...extra } });

test("catalog matches the UI modules; every table has exactly one branch rule", () => {
  assert.deepEqual(Object.keys(CRM_CATALOG).sort(), Object.keys(CRM_MODULES).sort());
  const contact = new Set(Object.values(CRM_CATALOG).flatMap((ts) => Object.entries(ts).flatMap(([t, s]) => s.contact.map((c) => `${t}.${c}`))));
  for (const [m, tables] of Object.entries(CRM_CATALOG)) for (const [t, s] of Object.entries(tables)) {
    assert.ok(s.columns.length, `${m}.${t}`);
    assert.equal([s.branchColumn, s.branchVia, s.branchless].filter(Boolean).length, 1, `${m}.${t} branch rule`);
    assert.ok(s.columns.includes(s.dateColumn), `${m}.${t} date column`);
    for (const c of s.columns) {
      assert.ok(!contact.has(`${t}.${c}`), `${m}.${t}.${c} is contact data`);
      assert.doesNotMatch(c, /phone|mobile|address|_url|storage|drive_|account_number|ifsc|policy_no/, `${m}.${t}.${c}`);
    }
  }
});

test("branch scope is forced by name and covers the split Sitapura sheets", async () => {
  const jc = planCrmQuery(reader(["job_cards"], ["Sitapura"]), { table: "open_job_cards" });
  assert.deepEqual(jc.branch, { col: "branch", val: ["Sitapura", "Sitapura EV", "Sitapura PV"] });
  assert.ok(!jc.columns.includes("account_phone_number"));
  assert.deepEqual(planCrmQuery(reader(["job_cards"], ["Ajmer Road"]), { table: "open_job_cards" }).branch.val, ["Ajmer Road"]);
  assert.equal(planCrmQuery(reader(["job_cards"]), { table: "open_job_cards" }).branch, null);
  // A malformed branch list must never widen to all branches.
  assert.deepEqual(planCrmQuery(reader(["job_cards"], [null, " "]), { table: "open_job_cards" }).branch.val, []);
  assert.throws(() => planCrmQuery(reader(["insurance_renewal"], ["Sitapura"]), { table: "insurance_renewal_assignments" }), /not branch-specific/);
  assert.throws(() => planCrmQuery(reader(["parts"]), { table: "open_job_cards" }), /no read access to the job_cards/);

  const plan = planCrmQuery(reader(["accounts"], ["Shahpura"]), { table: "accounts_mechanical_invoices", mode: "count" });
  assert.equal(branchEmbed(plan.branch.embed), "service_reception_entries!accounts_mechanical_invoices_reception_entry_id_fkey!inner(branch)");
  const calls = [];
  const builder = new Proxy({}, { get: (_t, p) => (p === "then" ? (ok) => ok({ data: [], count: 7, error: null }) : (...a) => { calls.push([p, ...a]); return builder; }) });
  assert.equal(JSON.parse(await runCrmQuery({ from: () => builder }, plan)).count, 7);
  assert.ok(calls.some((c) => c[0] === "in" && c[1] === "service_reception_entries.branch" && c[2][0] === "Shahpura"));
  assert.ok(!crmToolSchema(reader(["parts"])).input_schema.properties.table.enum.includes("open_job_cards"));
});

test("nothing from the sales CRM is switched on", () => {
  assert.deepEqual([DEFAULT_SCOPE_TABLES, READONLY_SCOPE_TABLES, CORRECTION_TABLES], [[], [], []]);
  assert.deepEqual(AUDIT_MODULES, {});
  assert.deepEqual(auditModules(reader(Object.keys(CRM_MODULES))), []);
  assert.throws(() => planCrmAudit(reader(["job_cards"]), { module: "job_cards" }), /Unknown audit module/);
  assert.deepEqual(Object.keys(NATIVE_PROCEDURES), PROVIDERS["CRM Native"].models);
});

const ACTIONS = [
  { rpc: "quote_approve", module: "job_cards", description: "Approve a quote", enabled: true, args_schema: { type: "object", additionalProperties: false, required: ["p_quote_id"], properties: { p_quote_id: { type: "integer", minimum: 1 }, p_note: { type: ["string", "null"], maxLength: 20 } } } },
  { rpc: "help_ticket_hold", module: "complaints", description: "Hold a ticket", enabled: true, args_schema: { type: "object", additionalProperties: false, required: ["p_ticket_id"], properties: { p_ticket_id: { type: "string", format: "uuid" } } } },
  { rpc: "stock_off", module: "job_cards", description: "disabled", enabled: false, args_schema: { type: "object" } },
];

test("CRM action args are checked against the allow-list schema", () => {
  assert.ok(checkCrmAction(ACTIONS, ["job_cards"], "quote_approve", { p_quote_id: 3 }).action);
  assert.match(checkCrmAction(ACTIONS, ["job_cards"], "quote_approve", { p_quote_id: 0 }).error, /at least|minimum|>=/);
  assert.match(checkCrmAction(ACTIONS, ["job_cards"], "quote_approve", { p_quote_id: 3, p_extra: 1 }).error, /p_extra/);
  assert.match(checkCrmAction(ACTIONS, ["job_cards"], "quote_approve", {}).error, /p_quote_id/);
  assert.match(checkCrmAction(ACTIONS, ["job_cards"], "quote_approve", { p_quote_id: "3" }).error, /integer/);
  assert.match(checkCrmAction(ACTIONS, ["job_cards"], "quote_approve", { p_quote_id: 3, p_note: "x".repeat(21) }).error, /at most 20/);
  assert.ok(checkCrmAction(ACTIONS, ["job_cards"], "quote_approve", { p_quote_id: 3, p_note: null }).action);
  assert.match(checkCrmAction(ACTIONS, ["job_cards"], "help_ticket_hold", { p_ticket_id: "x" }).error, /complaints module/);
  assert.match(checkCrmAction(ACTIONS, ["job_cards"], "stock_off", {}).error, /not an allow-listed/);
  assert.match(checkCrmAction(ACTIONS, ["job_cards"], "drop_everything", {}).error, /not an allow-listed/);
  assert.match(checkCrmAction(ACTIONS, ["job_cards"], "quote_approve", [3]).error, /object/);
  assert.deepEqual(validateArgs({ type: "string", format: "uuid" }, "1a2b3c4d-0000-4000-8000-000000000000"), []);
  assert.equal(validateArgs({ type: "string", format: "date" }, "2026-02-30").length, 1);
  assert.equal(summarizeRpcResult({ ok: true, booking: { name: "x" } }), "ok: true");
  assert.equal(summarizeRpcResult([1, 2]), "returned 2 rows");
});

test("propose_crm_action is offered only with crm_write and only for granted modules", async () => {
  const store = createMemoryStore({ crmActions: ACTIONS });
  assert.equal(await crmActionTool(makeAgent({ access: { modules: ["job_cards"], operations: ["read"] } }), store), null);
  assert.equal(await crmActionTool(makeAgent({ access: { modules: ["parts"], operations: ["read", "crm_write"] } }), store), null);
  const tool = await crmActionTool(makeAgent({ access: { modules: ["job_cards"], operations: ["read", "crm_write"] } }), store);
  assert.equal(tool.name, "propose_crm_action");
  assert.equal(tool.operation, "crm_write");
  assert.equal(tool.alwaysApprove, true);
  assert.deepEqual(tool.input_schema.properties.rpc.enum, ["quote_approve"]);
  assert.match(await tool.validate({ rpc: "quote_approve", args: { p_quote_id: 1 } }), /reason/);
  assert.equal(await tool.validate({ rpc: "quote_approve", args: { p_quote_id: 1 }, reason: "stale" }), null);
  assert.deepEqual(tool.approvalPayload({ rpc: "quote_approve", args: { p_quote_id: 1 }, reason: "stale" }), { tool: "crm_action", tool_name: "propose_crm_action", rpc: "quote_approve", args: { p_quote_id: 1 }, reason: "stale" });
  assert.equal((await tool.execute({}, {})).is_error, true, "never runs without an approval");

  const connectors = [{ id: "1", key: "crm", kind: "crm", enabled: true, config: {} }];
  const agent = makeAgent({ tools: ["crm"], access: { modules: ["job_cards"], operations: ["read", "crm_write"] } });
  const names = (await buildToolset({ agent, task: { id: "t", depth: 0 }, store, cfg: { env: {} }, settings: {}, connectors, agents: [agent] })).map((t) => t.name).sort();
  assert.deepEqual(names, ["crm_query", "propose_crm_action", "search_knowledge"]);
});

test("propose_crm_action: approval pause, no RPC from the runner, resume gets the recorded outcome", async () => {
  const agent = makeAgent({ provider: "Gemini", model: "gemini-2.5-pro", access: { modules: ["job_cards"], operations: ["read", "crm_write"] }, approval_required: ["crm_write"] });
  const rpcCalls = [];
  const store = createMemoryStore({ agents: [agent], crmActions: ACTIONS, client: { rpc: async (...a) => { rpcCalls.push(a); return { data: null, error: null }; } } });
  const adapter = scriptedAdapter([
    { toolCalls: [
      { id: "c0", name: "propose_crm_action", input: { rpc: "quote_approve", args: { p_quote_id: "x" }, reason: "bad args" } },
      { id: "c1", name: "propose_crm_action", input: { rpc: "quote_approve", args: { p_quote_id: 42 }, reason: "Quote 42 pending 9 days" } },
    ] },
    { text: "Quote 42 approved." },
  ]);
  const deps = { store, cfg: { env: {} }, adapters: { gemini: adapter, claude: adapter, openai: adapter }, engine: () => adapter, buildTools: async () => [await crmActionTool(agent, store)] };
  await store.insertTask({ title: "Audit", instruction: "Audit quotes", agent_id: agent.id });
  let [task] = await store.claimTasks("r", ["techwheels_runner"], 1);
  await runTask(task, deps);
  let t = await store.getTask(task.id);
  assert.equal(t.status, "awaiting_approval");
  assert.equal(store._s.approvals.length, 1, "invalid proposal never reaches a human");
  const a = store._s.approvals[0];
  assert.ok(isCrmActionApproval(a));
  assert.equal(a.payload.rpc, "quote_approve");
  assert.deepEqual(a.payload.args, { p_quote_id: 42 });
  assert.equal(a.action, "crm_write");

  // The approver ran the RPC from the Approvals page and recorded its result.
  Object.assign(a, { status: "approved", decision_note: "Ran quote_approve: ok: true" });
  a.payload = { ...a.payload, result: { ok: true } };
  t.status = "queued";
  [task] = await store.claimTasks("r", ["techwheels_runner"], 1);
  await runTask(task, deps);
  t = await store.getTask(task.id);
  assert.equal(t.status, "completed");
  assert.equal(rpcCalls.length, 0, "the runner never executes CRM actions");
  const results = adapter.calls[1].transcript.find((e) => e.role === "tool").results;
  assert.equal(results[0].is_error, true);
  assert.match(results[0].content, /Invalid arguments/);
  assert.match(results[1].content, /Recorded result: \{"ok":true\}/);
  assert.match(crmActionOutcome({ decision_note: "done" }), /Approved by a human: done/);
});

