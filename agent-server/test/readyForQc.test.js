// DBL-0327: the browser rules added to the EV / PV job card employees for "Ready For QC", read from the migration itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { browserTools } from "../src/tools/browser.js";

const sql = readFileSync(new URL("../../supabase/migrations/20261231560000_ai_os_ready_for_qc_DBL_0327.sql", import.meta.url), "utf8");
const rules = JSON.parse(sql.match(/'(\{"payment_fields"[\s\S]*?\})'\)/)[1]);
const deny = JSON.parse(sql.match(/'deny_texts'\) \|\| '(\[.*?\])'/)[1]);
const agent = { id: "e7a0c0de-0322-4000-a000-000000000001", name: "PV Accident Job Card", access: {
  browser: { allowed_hosts: ["carsdms.inservices.tatamotors.com"], deny_texts: deny, edit_approval: false },
  workflow_authorization: { enabled: true, texts: [], ...rules } } };
const task = { id: "t1", input: { subject: "pv-qc:t1", live: true, supervised: true } };
const store = { liveApproval: async () => ({ task_id: "t1", agent_id: agent.id, subject: "pv-qc:t1", authorization: { payment: { mode: "Ready For QC" } } }) };
const els = {
  sub: { tag: "input", name: "Sub Status", editable: true }, remarks: { tag: "input", name: "QC Remarks", editable: true }, km: { tag: "input", name: "Current KM", editable: true },
  jobs: { tag: "input", name: "Job Entry Complete?", toggle: true }, jc: { tag: "a", name: "JC-MbtPlt-JP1-2627-011701" },
};
const tools = browserTools({ agent, task, store, cfg: { env: { AI_OS_BROWSER_URL: "http://browser-host:7400", BROWSER_HOST_TOKEN: "x".repeat(32) } }, clientFactory: () => ({ describe: async (_id, ref) => els[ref] }) });
const tool = (n) => tools.find((t) => t.name === n);

test("Sub Status takes only Ready For QC, without asking a person", async () => {
  const type = tool("browser_type");
  assert.equal(await type.validate({ ref: "sub", text: "Ready For QC" }), null);
  assert.ok(await type.authorize({ ref: "sub", text: "Ready For QC" }));
  assert.match(await type.validate({ ref: "sub", text: "Closed" }), /Nothing was entered/);
  assert.match(await tool("browser_select").validate({ ref: "sub", value: "Closed" }), /Nothing was entered/);
});

test("other job card fields and boxes are refused; opening job cards still works", async () => {
  const type = tool("browser_type");
  assert.match(await type.validate({ ref: "remarks", text: "x" }), /protected field/);
  assert.equal(await type.validate({ ref: "km", text: "100" }), null);
  assert.equal(await type.needsApproval({ ref: "km", text: "100" }), false);
  const click = tool("browser_click");
  assert.match(await click.validate({ ref: "jobs" }), /not allowed/);
  assert.equal(await click.validate({ ref: "jc" }), null);
  assert.equal(await click.needsApproval({ ref: "jc" }), false);
});
