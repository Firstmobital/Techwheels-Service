// DBL-0327: the browser rules of "PV Ready For QC", read from the migration itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { browserTools } from "../src/tools/browser.js";

const sql = readFileSync(new URL("../../supabase/migrations/20261231560000_ai_os_pv_ready_for_qc_DBL_0327.sql", import.meta.url), "utf8");
const agent = { id: "e7a0c0de-0327-4000-a000-000000000001", name: "PV Ready For QC", access: JSON.parse(sql.match(/\$j\$([\s\S]*?)\$j\$/)[1]) };
const task = { id: "t1", input: { subject: "pv-qc:t1", live: true, supervised: true } };
const store = { liveApproval: async () => ({ task_id: "t1", agent_id: agent.id, subject: "pv-qc:t1", authorization: { payment: { mode: "Ready For QC" } } }) };
const els = {
  sub: { tag: "input", name: "Sub Status", editable: true }, status: { tag: "input", name: "Status", editable: true },
  parts: { tag: "input", name: "Parts Entry Complete?", toggle: true }, qc: { tag: "input", name: "Quality Check", toggle: true },
  other: { tag: "input", name: "Some Box", toggle: true }, jc: { tag: "a", name: "JC-MbtPlt-JP1-2627-011701" },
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

test("Status and the tick boxes are never changed", async () => {
  assert.match(await tool("browser_type").validate({ ref: "status", text: "Closed" }), /protected field/);
  const click = tool("browser_click");
  assert.match(await click.validate({ ref: "parts" }), /not allowed/);
  assert.match(await click.validate({ ref: "qc" }), /not allowed/);
  assert.equal(await click.validate({ ref: "jc" }), null);
  assert.equal(await click.needsApproval({ ref: "jc" }), false);
});
