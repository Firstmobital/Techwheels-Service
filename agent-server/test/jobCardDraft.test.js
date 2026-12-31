import { test } from "node:test";
import assert from "node:assert/strict";
import { jobCardDraftTools } from "../src/tools/jobCardDraft.js";

const cfg = { env: { AI_OS_BROWSER_URL: "http://b", BROWSER_HOST_TOKEN: "t" } };
const agent = { id: "a1", access: { browser: { allowed_hosts: ["dms.example"], start_url: "https://dms.example/", txn_actions: { "Service Requests:New": "service_request", "Job Card:New Job Card": "job_card" } } } };
const old = { SR_Number: "SR-1", Serial_Number: "MAT1", Created: "02/11/2026 10:00:00 AM" };
const click = { kind: "service_request", status: "done", created_at: "2026-12-31T05:05:49Z" };
function make({ pages = [[old]], ledger = [click], list = {}, clear = { ok: true }, subject = "pv-jc:7", chassis = "MAT1" } = {}) {
  const calls = [], cleared = [];
  let at = 0;
  const tools = jobCardDraftTools({
    agent, cfg, task: { id: "t1", input: { subject, reg: "RJ14XX0001", chassis } },
    store: { bookingLedger: async () => ledger, jobCardDraftClear: async (...a) => { cleared.push(a); return clear; } },
    clientFactory: () => ({ act: async (id, b) => {
      calls.push(b);
      if (b.step === "search") at = 0; else if (b.step === "next") at++;
      return { data: { lists: [{ found: true, missing: [], rows: b.step === "screen" ? [] : pages[at], more: at < pages.length - 1, ...(b.step === "screen" ? {} : list) }] } };
    } }),
  });
  return { tool: tools[0], calls, cleared };
}

test("only job card tasks have the check", () => {
  assert.equal(make({ subject: "estimate:1" }).tool, undefined);
  assert.equal(make({ subject: "ev-jc:9" }).tool.name, "job_card_draft_check");
});
test("nothing saved: both searches are read to the end, then New is allowed again", async () => {
  const m = make({ pages: [[old], [{ ...old, SR_Number: "SR-2", Created: "30/12/2026 09:00:00 PM" }]] });
  const r = await m.tool.execute({});
  assert.ok(!r.is_error, r.content);
  assert.deepEqual(m.calls.filter((c) => c.step === "search").map((c) => c.fields), [{ "Registration No.": "RJ14XX0001" }, { "Chassis No": "MAT1" }]);
  assert.equal(m.calls.filter((c) => c.step === "next").length, 2);
  assert.deepEqual([m.cleared.length, m.cleared[0][3].newer, m.cleared[0][3].since, m.cleared[0][3].rows], [1, 0, "2026-12-31", 4]);
});
test("an SR of the day of the click is named and New stays blocked, also on a later page", async () => {
  const m = make({ pages: [[old], [{ ...old, SR_Number: "SR-NEW", Created: "31/12/2026 10:36:00 AM" }]] });
  const r = await m.tool.execute({});
  assert.ok(r.is_error); assert.match(r.content, /SR-NEW.*stays blocked/); assert.equal(m.cleared.length, 0);
});
test("anything unclear never counts as nothing saved", async () => {
  for (const o of [{ list: { found: false } }, { list: { missing: ["Created"] } }, { pages: [[{ ...old, Created: "" }]] }, { pages: [[{ ...old, SR_Number: "" }]] },
    { ledger: [click, { kind: "job_card", status: "done" }] }, { pages: Array(20).fill([old]) }]) {
    const m = make(o), r = await m.tool.execute({});
    assert.ok(r.is_error, JSON.stringify(o)); assert.equal(m.cleared.length, 0);
  }
  assert.ok((await make({ clear: { ok: false, reason: "x" } }).tool.execute({})).is_error);
});
test("no click on record: nothing is searched", async () => {
  const m = make({ ledger: [] }); assert.ok(!(await m.tool.execute({})).is_error); assert.equal(m.calls.length, 0);
});
