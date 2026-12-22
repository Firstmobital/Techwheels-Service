// Runs under both `node --test` and `vitest run`.
const { test } = globalThis.process?.env?.VITEST ? await import("vitest") : await import("node:test");
import assert from "node:assert/strict";
import { AUDIT_MODULES, approveAndRunCrmAction, checkCrmAction, crmActionOutcome, isCrmActionApproval, isRealDate, summarizeRpcResult, validateArgs } from "./crmActions.js";
import { CRM_MODULES } from "./constants.js";

const ACTION = {
  rpc: "quote_reject", module: "job_cards", description: "Reject a quote", enabled: true,
  args_schema: { type: "object", additionalProperties: false, required: ["p_quote_id", "p_reason"], properties: { p_quote_id: { type: "integer", minimum: 1 }, p_reason: { type: "string", minLength: 3, maxLength: 200 } } },
};
const future = new Date(Date.now() + 3600_000).toISOString();
const approval = (over = {}) => ({ id: "ap1", kind: "tool_call", status: "pending", expires_at: future, payload: { tool: "crm_action", tool_name: "propose_crm_action", rpc: "quote_reject", args: { p_quote_id: 9, p_reason: "Expired price" }, reason: "stale" }, ...over });

test("module lists agree", () => {
  for (const m of Object.keys(AUDIT_MODULES)) assert.ok(CRM_MODULES[m], m);
  assert.equal(Object.keys(AUDIT_MODULES).length, 0, "no audit procedure ships with the service CRM");
});

test("argument validation follows the allow-list schema", () => {
  assert.ok(checkCrmAction([ACTION], ["job_cards"], "quote_reject", { p_quote_id: 9, p_reason: "old price" }).action);
  assert.match(checkCrmAction([ACTION], ["job_cards"], "quote_reject", { p_quote_id: 9 }).error, /p_reason/);
  assert.match(checkCrmAction([ACTION], ["job_cards"], "quote_reject", { p_quote_id: 9, p_reason: "ok!", p_x: 1 }).error, /p_x/);
  assert.match(checkCrmAction([ACTION], ["parts"], "quote_reject", { p_quote_id: 9, p_reason: "old" }).error, /not granted/);
  assert.match(checkCrmAction([{ ...ACTION, enabled: false }], ["job_cards"], "quote_reject", {}).error, /allow-listed/);
  assert.deepEqual(validateArgs({ type: ["string", "null"], enum: ["A", null] }, null), []);
  assert.equal(validateArgs({ type: "array", items: { type: "integer" }, maxItems: 2 }, [1, 2, 3]).length, 1);
  assert.equal(isRealDate("2026-02-28"), true);
  assert.equal(isRealDate("2026-02-30"), false);
});

test("approval helpers", () => {
  assert.equal(isCrmActionApproval(approval()), true);
  assert.equal(isCrmActionApproval({ kind: "tool_call", payload: { tool: "send_whatsapp" } }), false);
  assert.equal(summarizeRpcResult(null), "completed");
  assert.equal(summarizeRpcResult({ success: true, customer_name: "X" }), "success: true");
  assert.match(crmActionOutcome({ decision_note: "n", payload: { result: { ok: true } } }), /Recorded result: \{"ok":true\}/);
});

function deps() {
  const calls = [];
  return {
    calls,
    callRpc: async (name, args) => { calls.push(["rpc", name, args]); return { ok: true }; },
    decide: async (note) => { calls.push(["decide", note]); },
    recordResult: async (r) => { calls.push(["record", r]); },
  };
}

test("approve & run: runs the RPC, then approves with the summary, then records the result", async () => {
  const d = deps();
  const out = await approveAndRunCrmAction({ approval: approval(), action: ACTION, note: "checked", ...d });
  assert.deepEqual(out, { summary: "ok: true", recorded: true });
  assert.deepEqual(d.calls, [
    ["rpc", "quote_reject", { p_quote_id: 9, p_reason: "Expired price" }],
    ["decide", "Ran quote_reject: ok: true — checked"],
    ["record", { ok: true, rpc: "quote_reject", summary: "ok: true" }],
  ]);
});

test("approve & run: an RPC failure approves nothing", async () => {
  const d = deps();
  d.callRpc = async () => { throw new Error("permission denied"); };
  await assert.rejects(approveAndRunCrmAction({ approval: approval(), action: ACTION, ...d }), /failed, so nothing was approved: permission denied/);
  assert.equal(d.calls.length, 0);
});

test("approve & run: refuses unlisted, disabled, invalid, decided or expired proposals before running", async () => {
  for (const [ap, action, re] of [
    [approval(), null, /allow-list/],
    [approval(), { ...ACTION, rpc: "other" }, /allow-list/],
    [approval({ payload: { ...approval().payload, args: { p_quote_id: -1, p_reason: "x" } } }), ACTION, /Invalid arguments/],
    [approval({ status: "approved" }), ACTION, /already been decided/],
    [approval({ expires_at: "2020-01-01T00:00:00Z" }), ACTION, /expired/],
    [approval({ payload: { tool: "send_whatsapp" } }), ACTION, /not a CRM action/],
  ]) {
    const d = deps();
    await assert.rejects(approveAndRunCrmAction({ approval: ap, action, ...d }), re);
    assert.equal(d.calls.length, 0);
  }
});

test("approve & run: a failed approval after the RPC ran says so; a failed result record is tolerated", async () => {
  const d = deps();
  d.decide = async () => { throw new Error("approval expired"); };
  await assert.rejects(approveAndRunCrmAction({ approval: approval(), action: ACTION, ...d }), /RAN \(ok: true\).*Do not run it again/);
  const d2 = deps();
  d2.recordResult = async () => { throw new Error("nope"); };
  assert.deepEqual(await approveAndRunCrmAction({ approval: approval(), action: ACTION, ...d2 }), { summary: "ok: true", recorded: false });
});

test("argument validation ignores inherited keys and needs a closed schema", () => {
  const args = JSON.parse('{"p_quote_id": 9, "p_reason": "old price", "__proto__": {"x": 1}}');
  assert.match(checkCrmAction([ACTION], ["job_cards"], "quote_reject", args).error, /__proto__ is not an allowed argument/);
  assert.match(checkCrmAction([ACTION], ["job_cards"], "quote_reject", { p_quote_id: 9, p_reason: "old", constructor: 1 }).error, /constructor/);
  const open = { ...ACTION, args_schema: { ...ACTION.args_schema, additionalProperties: true } };
  assert.match(checkCrmAction([open], ["job_cards"], "quote_reject", { p_quote_id: 9, p_reason: "old" }).error, /closed argument schema/);
});

test("approve & run: refuses an approval about to expire, and checks it was recorded as approved", async () => {
  const d = deps();
  await assert.rejects(approveAndRunCrmAction({ approval: approval({ expires_at: new Date(Date.now() + 5 * 60_000).toISOString() }), action: ACTION, ...d }), /expires within 10 minutes/);
  assert.equal(d.calls.length, 0);
  const d2 = deps();
  await assert.rejects(approveAndRunCrmAction({ approval: approval(), action: ACTION, reload: async () => ({ status: "expired" }), ...d2 }), /RAN \(ok: true\).*now expired/);
  const d3 = deps();
  assert.deepEqual(await approveAndRunCrmAction({ approval: approval(), action: ACTION, reload: async () => ({ status: "approved" }), ...d3 }), { summary: "ok: true", recorded: true });
});
