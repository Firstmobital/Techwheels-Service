// The program checks a reported job card in the DMS itself, for every AI provider, and says what the page shows.
import "./scopedTables.js";
import test from "node:test";
import assert from "node:assert/strict";
import { proofEnforced, proveJobCard } from "../src/jobCardProof.js";
import { factsText, jobCardBlock, pageFacts } from "../src/pageFacts.js";
import { browserTools } from "../src/tools/browser.js";

const CFG = { env: { AI_OS_BROWSER_URL: "http://b", BROWSER_HOST_TOKEN: "x".repeat(32) } };
const HOST = "dms.example"; const URL_ = `https://${HOST}/siebel/app/workshop/enu?SWECmd=GotoView`;
const agent = { id: "a1", provider: "Cursor", access: { operations: ["browser_act"], browser: { allowed_hosts: [HOST], start_url: `https://${HOST}/siebel/app/workshop/enu`, txn_actions: { "Service Requests:New": "service_request", "Job Card:New Job Card": "job_card" } } } };
const task = { id: "t1", input: { subject: "pv-jc:1", reg: "RJ14AA0001", chassis: "MAT00000000000001", supervised: true } };
const row = (sr, made, o = {}) => ({ sr, made, type: "Accident", status: "Open", chassis: task.input.chassis, reg: task.input.reg, jc: "", ...o });
const OLD = row("SR-P/24-1", "01/02/2025 10:00 AM", { type: "Paid Service", status: "Closed", jc: "JC-P-2425-007661" });
const NEW = row("SR-P/26-9", "02/01/2027 10:22 AM");
// A list with pages, an old row selected by itself, and the job card list of the selected row under it. No job card column (PV).
function dms(rows, { size = 2, broken = false } = {}) {
  let found = [], top = 0, sel = null; const calls = [];
  const lists = () => [{ name: "Service Requests", counter: `${top + 1} - ${Math.min(top + size, found.length)} of ${Math.min(top + size, found.length)}${top + size < found.length ? "+" : ""}`, more: top + size < found.length, before: top > 0,
    labels: { SR_Number: "SR #", Service_Type: "Service Type", Serial_Number: "Chassis No.", R: "Registration No.", Status: "Status", Created: "SR Created Date/Time" },
    rows: found.slice(top, top + size).map((r) => ({ selected: r === sel, cells: { SR_Number: r.sr, Service_Type: r.type, Serial_Number: r.chassis, R: r.reg, Status: r.status, Created: r.made } })) },
  { name: "Job Card", counter: "", labels: { Order_Number: "Job Card #" }, rows: sel?.jc ? [{ selected: true, cells: { Order_Number: sel.jc } }] : [], more: false, before: false }];
  const view = () => `Service Request Field Service Details: ${sel?.sr || ""}`;
  const client = {
    status: async () => ({ open: true, url: URL_ }),
    snapshot: async () => ({ url: URL_, title: view(), frames: [{ frame: 0, elements: [], text: "" }], lists: lists() }), open: async () => ({ url: URL_ }),
    describe: async (_i, ref) => ({ tag: "button", name: ref === "jc" ? "Job Card:New Job Card" : "Service Requests:New" }),
    act: async (_i, b) => {
      calls.push(b.step || b.action);
      if (broken) throw new Error("The search form was not found.");
      if (b.step === "search") { found = rows.filter((r) => (!b.fields["Registration No."] || r.reg === b.fields["Registration No."]) && (!b.fields["Chassis No"] || r.chassis === b.fields["Chassis No"]) && (!b.fields["SR #"] || r.sr === b.fields["SR #"])); top = 0; sel = found[0]; }
      if (b.step === "next") { top += size; sel = found[top]; }
      if (b.step === "select") sel = found.find((r) => r.sr === b.value);
      return { url: URL_, title: view(), data: { view: view(), lists: [], all: lists() } };
    },
  };
  return { client, calls };
}
const report = (o = {}) => { const r = { RESULT: "EXISTS", REG: task.input.reg, CHASSIS: task.input.chassis, SR: NEW.sr, JC: "JC-P-2627-000001", ...o }; return Object.entries(r).map(([k, v]) => `${k}: ${v}`).join("\n"); };
const prove = (rows, o, more) => proveJobCard({ agent, task, answer: report(o), cfg: CFG, store: {}, wait: async () => {}, clientFactory: () => dms(rows, more).client });

test("the failure of 2 January 2027: the job card of the selected old row is refused for today's service request", async () => {
  const r = await prove([OLD, NEW], { JC: OLD.jc });
  assert.match(r.wrong, /shows no job card for SR-P\/26-9, not JC-P-2425-007661/);
  assert.match((await prove([OLD, NEW], { SR: OLD.sr, JC: OLD.jc })).wrong, /"Paid Service" service request, not an Accident/);
});
test("a right report is proven, also when its row is on another page than the last", async () => {
  const mine = { ...NEW, jc: "JC-P-2627-000001" }; const others = Array.from({ length: 5 }, (_, k) => ({ ...OLD, sr: `SR-O/${k}` }));
  for (const rows of [[mine], [OLD, mine], [...others, mine], [OLD, OLD, mine, ...others]]) {
    const r = await prove(rows, { RESULT: "OPENED" });
    assert.equal(r.ok?.jc, mine.jc, JSON.stringify(r)); assert.equal(r.ok.sr, mine.sr);
  }
});
test("another car, an older accident visit, a cancelled or unknown service request are refused", async () => {
  const jc = "JC-P-2627-000001"; const mine = { ...NEW, jc };
  assert.match((await prove([{ ...mine, chassis: "MAT00000000000002" }])).wrong, /belongs to chassis/);
  assert.match((await prove([mine, row("SR-P/26-10", "02/01/2027 11:00 AM")])).wrong, /older visit.*SR-P\/26-10/);
  assert.match((await prove([{ ...mine, status: "Cancelled" }])).wrong, /cancelled/);
  assert.match((await prove([OLD])).wrong, /shows no SR-P\/26-9/);
  assert.match((await prove([mine], { REG: "RJ14AA0002" })).wrong, /the task is for RJ14AA0001/);
  assert.match((await prove([mine], { CHASSIS: "" })).wrong, /chassis nothing/);
  assert.match((await prove([mine], { JC: "" })).wrong, /no job card number/);
});
test("what cannot be read is never called proven; other results and other tasks are not checked", async () => {
  assert.match((await prove([NEW], {}, { broken: true })).unable, /search form/);
  assert.match((await prove([{ ...NEW, made: "" }])).unable, /cannot be read/);
  assert.equal(await prove([NEW], { RESULT: "HOLD" }), null);
  assert.equal(await proveJobCard({ agent, task: { input: { subject: "estimate:1" } }, answer: report(), cfg: CFG, store: {} }), null);
});
test("the page facts name the owner of the job card list and the pages not read", async () => {
  const d = dms([OLD, NEW, { ...OLD, sr: "SR-O/3" }]); await d.client.act("", { step: "search", fields: { "Registration No.": task.input.reg } });
  const snap = await d.client.snapshot(); const t = factsText(snap, task);
  assert.match(t, /Car of this task: RJ14AA0001/);
  assert.match(t, /"Service Requests": 2 rows here, rows 1 - 2 of 2\+; more rows on a next page: YES/);
  assert.match(t, /SR-P\/24-1 \| Paid Service .*job card: JC-P-2425-007661 {3}<- SELECTED/);
  assert.match(t, /SR-P\/26-9 \| Accident .*job card: not shown in this list, select the row/);
  assert.match(t, /Job card of SR-P\/24-1: JC-P-2425-007661/);
  assert.equal(factsText({ frames: [] }, task), "");
  assert.equal(pageFacts([], "x").requests, null);
});
const tools = (d, mode = "enforce", log = []) => Object.fromEntries(browserTools({ agent, cfg: CFG, task, store: { txnActive: async () => null, bookingLedger: async () => [], getSettings: async () => ({ job_card_proof: mode }), log: async (x) => { log.push(x.action); } }, clientFactory: () => d.client }).map((t) => [t.name, t]));
test("New Job Card: refused for an old, foreign or finished service request, for Cursor too", async () => {
  const d = dms([OLD, NEW]); const t = tools(d); await d.client.act("", { step: "search", fields: { "Registration No.": task.input.reg } });
  assert.match(await t.browser_click.validate({ ref: "jc" }), /Nothing was clicked.*already has the job card JC-P-2425-007661/);
  await d.client.act("", { step: "select", value: NEW.sr });
  assert.equal(await t.browser_click.validate({ ref: "jc" }), null);
  const facts = (r) => [{ name: "Service Requests", labels: { SR_Number: "SR #", Service_Type: "Service Type", Serial_Number: "C", R: "Registration No." }, rows: [{ cells: { SR_Number: "SR-1", Service_Type: "Accident", Serial_Number: task.input.chassis, R: task.input.reg, ...r } }] }];
  assert.equal(jobCardBlock(facts({}), "x SR-1", task), null);
  assert.match(jobCardBlock(facts({ Serial_Number: "MAT9" }), "x SR-1", task), /another car/);
  assert.match(jobCardBlock(facts({ R: "RJ1" }), "x SR-1", task), /another car/);
  assert.match(jobCardBlock(facts({ Service_Type: "Paid Service" }), "x SR-1", task), /not an Accident/);
});
test("New service request: refused until every page was read, for Cursor too", async () => {
  const d = dms([OLD, NEW, { ...OLD, sr: "SR-O/3" }]); const t = tools(d); await d.client.act("", { step: "search", fields: { "Registration No.": task.input.reg } });
  assert.match((await t.browser_snapshot.execute({})).content, /PAGE FACTS/);
  assert.match(await t.browser_click.validate({ ref: "sr" }), /Nothing was clicked: you have read only 2 rows/);
  await d.client.act("", { step: "next" }); await t.browser_snapshot.execute({});
  assert.equal(await t.browser_click.validate({ ref: "sr" }), null);
});
test("a car that the DMS knows only by its chassis is proven too, and a slow page is looked at again", async () => {
  const mine = { ...NEW, jc: "JC-P-2627-000001", reg: "" };
  assert.equal((await prove([{ ...OLD, chassis: "MAT00000000000009" }, mine])).ok?.jc, mine.jc);
  const d = dms([{ ...mine, reg: task.input.reg }]); const act = d.client.act; let n = 0;
  const client = { ...d.client, act: async (...a) => { if (n++ < 2) throw new Error("Timeout 30000ms exceeded"); return act(...a); } };
  assert.ok((await proveJobCard({ agent, task, answer: report(), cfg: CFG, store: {}, wait: async () => {}, clientFactory: () => client })).ok);
});
test("observe: both buttons stay allowed for Cursor and a log line says what would be refused", async () => {
  const log = []; const d = dms([OLD, NEW, { ...OLD, sr: "SR-O/3" }]); const t = tools(d, "observe", log); await d.client.act("", { step: "search", fields: { "Registration No.": task.input.reg } });
  await t.browser_snapshot.execute({});
  assert.equal(await t.browser_click.validate({ ref: "sr" }), null); assert.equal(await t.browser_click.validate({ ref: "jc" }), null);
  assert.deepEqual(log, ["job_card.would_block", "job_card.would_block"]);
  assert.deepEqual([proofEnforced({}, false), proofEnforced(null, false), proofEnforced({ job_card_proof: "enforce" }, false), proofEnforced({}, true)], [false, false, true, true]);
});
