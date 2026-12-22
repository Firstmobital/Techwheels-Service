// Booking recovery and stuck-run detection.
//
// A fake DMS counts every quote, Sales Order and payment really created. Each
// interruption point is simulated (the run stops after a step, or a click lands
// but its answer is lost), then a resumed run that naively tries the whole
// workflow again must still end with exactly one quote, one Sales Order, one
// payment and one CRM write-back, and only after the final check passes.
import "./scopedTables.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { browserTools, txnKind } from "../src/tools/browser.js";
import { dataScopeTools } from "../src/tools/dataScope.js";
import { bookingProgressTool, finalCheck } from "../src/tools/bookingProgress.js";
import { buildToolset } from "../src/tools/index.js";
import { createMemoryStore } from "./memoryStore.js";

const CFG = { env: { AI_OS_BROWSER_URL: "http://browser-host:7400", BROWSER_HOST_TOKEN: "x".repeat(32) } };
const SUBJECT = "opty:5-9XH4Z5JH";
const ROW = "8412";
const RECOVERY = { enabled: true, auto_resume: true, max_resumes: 2, verify: { variant_column: "variant_name", vc_column: "child_vc" } };
const AGENT = {
  id: "0bf00000-0000-4000-8000-000000000001", name: "Booking PV Jagatpura",
  access: {
    operations: ["read", "browser_act", "db_write"],
    browser: {
      allowed_hosts: ["carsdms.inservices.tatamotors.com"], credentials: ["tata-pv-dms"],
      deny_texts: ["Generate OTP", "Online Payment", "=Vehicle Allotment", "Get Price", "Pick Product"],
      approve_texts: ["Qualify", "Auto Quote", "Sales Order", "Save", "New Payment", "Payments:New"],
      txn_actions: { "Auto Quote": "quote", "New Payment": "payment", "Sales Order": "sales_order", "Payments:New": "payment" },
      edit_approval: true,
    },
    data_scopes: [{ name: "pv_booking_queue", table: "booking_temp", columns: ["id", "crm_opty_id", "child_vc", "variant_name", "crm_so_no"],
      filters: [{ column: "ev_pv", op: "eq", value: "PV" }, { column: "crm_so_no", op: "empty" }], write: { key: "id", columns: ["crm_so_no"], guard_empty: "crm_so_no" } }],
    workflow_authorization: {
      enabled: true, workflow: "PV booking", texts: ["Save", "Qualify", "Auto Quote", "Sales Order", "New Payment", "Payments:New"], keys: ["Control+s"],
      protected_fields: ["Mobile Phone #", "Source"], payment_fields: { amount: ["Amount"], mode: ["Payment Mode"], type: ["Payment Type"] },
      write_columns: ["crm_so_no"], result_pattern: "^SO-TstDlr-\\d{4}-\\d{6}$", recovery: RECOVERY,
    },
  },
};
const PAYMENT = { mode: "Cash", type: "Booking", amount: 51000 };
const CRM = { variant_name: "NEXON CREATIVE PLUS S 1.2 PETROL MT", child_vc: "54451234ABCD" };
const authRow = (taskId, source = "owner") => ({ task_id: taskId, agent_id: AGENT.id, subject: SUBJECT, row_key: ROW, source,
  authorization: { scope: "pv_booking_queue", table: "booking_temp", row_key: ROW, payment: PAYMENT } });
const liveTask = (id) => ({ id, title: `LIVE: ${SUBJECT}`, input: { live: true, supervised: true, subject: SUBJECT, watch: { scope: "pv_booking_queue", table: "booking_temp", row_key: ROW } } });

// The DMS: what really exists. Buttons carry Siebel's applet prefixes.
const ELEMENTS = {
  "3-1": { tag: "button", name: "Save", editable: false },
  "3-2": { tag: "button", name: "Qualify", editable: false },
  "3-3": { tag: "button", name: "Quotes:Auto Quote", editable: false },
  "3-4": { tag: "button", name: "Orders:Sales Order", editable: false },
  "3-5": { tag: "button", name: "Payments:New", editable: false },
};
function fakeDms() {
  const dms = { optySaved: 0, qualified: false, quotes: [], orders: [], payments: [], crm: { crm_so_no: null }, writes: 0, loseNextAnswer: false };
  let n = 0;
  const factory = () => ({
    open: async () => ({ url: "u", title: "Siebel" }),
    snapshot: async () => ({ url: "u", title: "t", frames: [] }),
    describe: async (_id, ref) => ELEMENTS[ref],
    status: async () => ({ open: true, controller: "agent" }),
    act: async (_id, body) => {
      const name = ELEMENTS[body.ref]?.name;
      if (body.action === "click") {
        if (name === "Save") dms.optySaved++;
        if (name === "Qualify") dms.qualified = true;
        if (name === "Quotes:Auto Quote") dms.quotes.push(`5-9XH8D${String(++n).padStart(3, "0")}`);
        if (name === "Orders:Sales Order") dms.orders.push(`SO-TstDlr-2627-00${1608 + ++n}`);
        if (name === "Payments:New") dms.payments.push({ amount: 51000, mode: "Cash", type: "Booking", receipt: `TstDlr-RCT-2627-00${1610 + ++n}` });
      }
      if (dms.loseNextAnswer) { dms.loseNextAnswer = false; const e = new Error("socket hang up"); e.status = 502; throw e; }
      return { ok: true, url: "u", title: "t" };
    },
  });
  return { dms, factory };
}

// The CRM queue table behind <scope>_update (validate reads the row, execute writes it once).
function fakeCrm(dms) {
  return {
    from() {
      const q = { update: null };
      const chain = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") {
            let data;
            if (q.update) {
              if (dms.crm.crm_so_no) data = [];
              else { dms.crm.crm_so_no = q.update.crm_so_no; dms.writes++; data = [{ id: Number(ROW), crm_so_no: dms.crm.crm_so_no }]; }
            } else data = dms.crm.crm_so_no ? [] : [{ id: Number(ROW), crm_so_no: null, ...CRM }];
            return (res) => Promise.resolve({ data, error: null }).then(res);
          }
          return (...args) => { if (prop === "update") q.update = args[0]; return chain; };
        },
      });
      return chain;
    },
  };
}

function runFor(store, factory, task) {
  const tools = Object.fromEntries([
    ...browserTools({ agent: AGENT, cfg: CFG, store, task, clientFactory: factory }),
    ...dataScopeTools({ agent: AGENT, store, env: {}, task }),
    bookingProgressTool({ agent: AGENT, store, task }),
  ].map((t) => [t.name, t]));
  // What the harness does for a tool call: validate → authorise → execute.
  const call = async (name, input) => {
    const t = tools[name];
    const why = t.validate ? await t.validate(input) : null;
    if (why) return { is_error: true, content: why, refused: true };
    const authorization = t.authorize ? await t.authorize(input) : null;
    if ((t.alwaysApprove || (t.needsApproval && await t.needsApproval(input))) && !authorization) return { is_error: true, content: "needs a person", refused: true };
    try { return await t.execute(input, { authorization }); } catch (err) { return { is_error: true, content: err.message }; }
  };
  return { tools, call };
}

const STEPS = ["opportunity", "qualified", "quote", "sales_order", "payment"];
const REF = { opportunity: "3-1", qualified: "3-2", quote: "3-3", sales_order: "3-4", payment: "3-5" };

// A fresh run of the workflow, stopping after `stopAfter` (the interruption).
async function firstRun(call, dms, stopAfter, { loseAnswer = false } = {}) {
  for (const step of STEPS) {
    if (step === stopAfter && loseAnswer) dms.loseNextAnswer = true;
    const r = await call("browser_click", { ref: REF[step] });
    if (step === stopAfter) return r;
    assert.ok(!r.is_error, `${step}: ${r.content}`);
    if (["quote", "sales_order", "payment"].includes(step)) {
      const value = step === "quote" ? dms.quotes.at(-1) : step === "sales_order" ? dms.orders.at(-1) : dms.payments.at(-1).receipt;
      assert.ok(!(await call("booking_progress", { action: "record", step, value, evidence: "on screen" })).is_error);
    }
  }
  return null;
}

// A resumed run: inspects the DMS, records what it finds, then (naively) tries
// every step again and writes back. Returns what it saw.
async function resumedRun(call, dms) {
  const seen = { refused: [], stopped: null };
  if (dms.optySaved) await call("booking_progress", { action: "record", step: "opportunity", evidence: "opportunity fields match the CRM" });
  if (dms.qualified) await call("booking_progress", { action: "record", step: "qualified", evidence: "stage 02 Qualified" });
  if (dms.quotes.length) await call("booking_progress", { action: "record", step: "quote", value: dms.quotes[0], evidence: "Quotes list" });
  if (dms.orders.length) await call("booking_progress", { action: "record", step: "sales_order", value: dms.orders[0], evidence: "Orders list" });
  if (dms.payments.length) await call("booking_progress", { action: "record", step: "payment", value: dms.payments[0].receipt, evidence: "Payment Details" });
  for (const step of STEPS) {
    const r = await call("browser_click", { ref: REF[step] });
    if (r.is_error) { seen.refused.push(step); continue; }
    if (["quote", "sales_order", "payment"].includes(step)) {
      const value = step === "quote" ? dms.quotes.at(-1) : step === "sales_order" ? dms.orders.at(-1) : dms.payments.at(-1).receipt;
      await call("booking_progress", { action: "record", step, value, evidence: "on screen" });
    }
  }
  if (!dms.orders.length || !dms.payments.length) { seen.stopped = "missing SO or payment"; return seen; }
  const pay = dms.payments;
  const check = await call("booking_progress", { action: "verify_final", dms_variant: CRM.variant_name, dms_child_vc: CRM.child_vc,
    payment_rows: pay.length, payment_total: String(pay.reduce((s, p) => s + p.amount, 0)), payment_mode: "Cash", payment_type: "Booking",
    receipt: pay[0].receipt, so_no: dms.orders[0] });
  if (check.is_error) { seen.stopped = check.content; return seen; }
  seen.write = await call("pv_booking_queue_update", { id: Number(ROW), values: { crm_so_no: dms.orders[0] }, evidence: "SO and receipt on screen" });
  return seen;
}

function setup() {
  const { dms, factory } = fakeDms();
  const store = createMemoryStore({ liveAuthorizations: [authRow("run-1"), authRow("run-2", "recovery")], crmRows: { [`booking_temp:${ROW}`]: { id: ROW, ...CRM } } });
  store.client = fakeCrm(dms);
  return { dms, factory, store };
}

test("txnKind recognises Siebel applet-prefixed buttons (the quote and SO were never ledgered before)", () => {
  const t = AGENT.access.browser.txn_actions;
  assert.equal(txnKind("Quotes:Auto Quote", t), "quote");
  assert.equal(txnKind("Orders:Sales Order", t), "sales_order");
  assert.equal(txnKind("Payments:New", t), "payment");
  assert.equal(txnKind("Sales Order", t), "sales_order");
  assert.equal(txnKind("Orders:Sales Orders", t), null);
  assert.equal(txnKind("Quotes:New", t), null);
  assert.equal(txnKind("Opportunity:Save", t), null);
});

for (const point of ["opportunity", "qualified", "quote", "sales_order", "payment", "before_writeback"]) {
  test(`interrupted after ${point}: the resumed run creates nothing twice and writes back once`, async () => {
    const { dms, factory, store } = setup();
    const run1 = runFor(store, factory, liveTask("run-1"));
    if (point === "before_writeback") {
      await firstRun(run1.call, dms, null);
    } else {
      const r = await firstRun(run1.call, dms, point);
      assert.ok(!r?.is_error, r?.content);
    }
    // The process dies here: whatever was "started" becomes uncertain.
    await store.txnMarkUnknown(AGENT.id, "runner restarted");
    const run2 = runFor(store, factory, liveTask("run-2"));
    const seen = await resumedRun(run2.call, dms);
    assert.equal(seen.stopped, null, seen.stopped);
    assert.ok(!seen.write.is_error, seen.write.content);
    assert.deepEqual([dms.quotes.length, dms.orders.length, dms.payments.length, dms.writes], [1, 1, 1, 1]);
    assert.equal(dms.crm.crm_so_no, dms.orders[0]);
    const p = await store.bookingProgress(AGENT.id, SUBJECT);
    assert.equal(p.status, "completed");
    assert.equal(p.steps.final_check.ok, true);
    assert.equal(p.steps.sales_order.value, dms.orders[0]);
    // The ledger holds one done entry per transaction, with the number seen on screen.
    const ledger = store._s.ledger.filter((l) => ["started", "done", "unknown"].includes(l.status));
    assert.deepEqual(ledger.map((l) => l.kind).sort(), ["payment", "quote", "sales_order"]);
    assert.ok(ledger.every((l) => l.status === "done" && l.detail.value));
  });
}

for (const step of ["quote", "sales_order", "payment"]) {
  test(`a ${step} click whose answer was lost: found in the DMS → locked and continued; not found → never repeated`, async () => {
    // (a) It landed: the resumed run finds it, records it, and carries on.
    {
      const { dms, factory, store } = setup();
      const r = await firstRun(runFor(store, factory, liveTask("run-1")).call, dms, step, { loseAnswer: true });
      assert.equal(r.is_error, true);
      assert.equal(store._s.ledger.find((l) => l.kind === step).status, "unknown");
      const seen = await resumedRun(runFor(store, factory, liveTask("run-2")).call, dms);
      assert.equal(seen.stopped, null, seen.stopped);
      assert.deepEqual([dms.quotes.length, dms.orders.length, dms.payments.length, dms.writes], [1, 1, 1, 1]);
    }
    // (b) The DMS shows nothing: the uncertain step is refused, nothing is written.
    {
      const { dms, factory, store } = setup();
      await firstRun(runFor(store, factory, liveTask("run-1")).call, dms, step === "quote" ? "qualified" : step === "sales_order" ? "quote" : "sales_order");
      store._s.ledger.push({ id: "u1", agent_id: AGENT.id, task_id: "run-1", subject: SUBJECT, kind: step, status: "unknown", detail: {} });
      const before = [dms.quotes.length, dms.orders.length, dms.payments.length];
      const seen = await resumedRun(runFor(store, factory, liveTask("run-2")).call, dms);
      assert.ok(seen.refused.includes(step));
      assert.deepEqual([dms.quotes.length, dms.orders.length, dms.payments.length], before, "nothing created");
      assert.equal(dms.writes, 0);
      assert.ok(seen.stopped);
    }
  });
}

test("SO and payment exist, only the write-back is pending: verified, then written once", async () => {
  const { dms, factory, store } = setup();
  dms.optySaved = 1; dms.qualified = true;
  dms.quotes.push("5-9XH8D591"); dms.orders.push("SO-TstDlr-2627-001609");
  dms.payments.push({ amount: 51000, mode: "Cash", type: "Booking", receipt: "TstDlr-RCT-2627-001611" });
  const { call } = runFor(store, factory, liveTask("run-2"));
  // Before the final check the write-back is refused.
  const early = await call("pv_booking_queue_update", { id: Number(ROW), values: { crm_so_no: "SO-TstDlr-2627-001609" }, evidence: "x" });
  assert.match(early.content, /verify_final/);
  const seen = await resumedRun(call, dms);
  assert.ok(!seen.write.is_error, seen.write.content);
  assert.deepEqual(seen.refused.sort(), ["payment", "quote", "sales_order"]);
  assert.equal(dms.writes, 1);
  assert.equal(dms.crm.crm_so_no, "SO-TstDlr-2627-001609");
});

test("final check: one payment row of the authorised amount, mode, type, receipt and SO; variant and Child VC only reported", () => {
  const ok = { variant: CRM.variant_name, child_vc: CRM.child_vc, payment_rows: 1, payment_total: "51,000.00", payment_mode: "Cash", payment_type: "Booking", receipt: "R1", so_no: "SO-TstDlr-2627-001609" };
  const args = (dms, extra = {}) => ({ dms, crm: { variant: CRM.variant_name, vc: CRM.child_vc }, payment: PAYMENT, soPattern: /^SO-TstDlr-\d{4}-\d{6}$/, recordedSo: "SO-TstDlr-2627-001609", ...extra });
  assert.equal(finalCheck(args(ok)).ok, true);
  assert.equal(finalCheck(args({ ...ok, variant: "nexon creative plus s 1.2 petrol mt" })).ok, true, "spacing/case only");
  const bad = (patch, re) => { const r = finalCheck(args({ ...ok, ...patch })); assert.equal(r.ok, false); assert.match(r.problems.join(" | "), re); };
  // GrokBot kept the DMS Child VC when the CRM one could not be saved, and reported it: a note, not a block.
  const vc = finalCheck(args({ ...ok, child_vc: "54450000XXXX" }));
  assert.equal(vc.ok, true);
  assert.match(vc.notes.join(" | "), /Child VC kept from DMS: "54450000XXXX"/);
  assert.equal(finalCheck(args({ ...ok, variant: "NEXON PURE 1.2 PETROL MT" })).ok, true);
  bad({ payment_rows: 2, payment_total: "102000" }, /2 payment rows.*102000/s);
  bad({ payment_total: "21000" }, /authorised amount is 51000/);
  bad({ payment_mode: "Cheque" }, /payment mode/);
  bad({ payment_type: "Others" }, /payment type/);
  bad({ receipt: "" }, /receipt/);
  bad({ so_no: "SO-TstDlr-2627-001700" }, /not the one recorded/);
  bad({ so_no: "1609" }, /does not look like/);
  assert.equal(finalCheck(args(ok, { crm: {} })).ok, true, "no CRM row read: still checked on the payment and SO");
});

test("a failed final check blocks the write-back and notifies the owner", async () => {
  const { dms, factory, store } = setup();
  dms.orders.push("SO-TstDlr-2627-001609");
  const { call } = runFor(store, factory, liveTask("run-2"));
  await call("booking_progress", { action: "record", step: "sales_order", value: "SO-TstDlr-2627-001609", evidence: "Orders" });
  const r = await call("booking_progress", { action: "verify_final", dms_variant: CRM.variant_name, dms_child_vc: CRM.child_vc, payment_rows: 1, payment_total: "21000",
    payment_mode: "Cash", payment_type: "Booking", receipt: "R1", so_no: "SO-TstDlr-2627-001609" });
  assert.equal(r.is_error, true);
  assert.match(r.content, /authorised amount is 51000/);
  assert.equal(store._s.notifications[0].event_key, "ai_os.final_check.failed:run-2");
  const w = await call("pv_booking_queue_update", { id: Number(ROW), values: { crm_so_no: "SO-TstDlr-2627-001609" }, evidence: "x" });
  assert.equal(w.is_error, true);
  assert.equal(dms.writes, 0);
});

test("booking_progress: evidence and numbers are required, SO format checked, and only in an authorised live run", async () => {
  const { factory, store } = setup();
  const { call } = runFor(store, factory, liveTask("run-1"));
  assert.match((await call("booking_progress", { action: "record", step: "quote", value: "Q1" })).content, /evidence/);
  assert.match((await call("booking_progress", { action: "record", step: "payment", evidence: "e" })).content, /receipt number/);
  assert.match((await call("booking_progress", { action: "record", step: "sales_order", value: "1609", evidence: "e" })).content, /does not look like/);
  const g = await call("booking_progress", { action: "get" });
  assert.match(g.content, /"status": "new"/);
  // Not offered / not usable outside an authorised live run.
  const other = bookingProgressTool({ agent: AGENT, store, task: { id: "x", input: { live: true, supervised: true, subject: SUBJECT } } });
  assert.equal((await other.execute({ action: "get" })).is_error, true);
  const names = async (task, agent = AGENT) => (await buildToolset({ agent, task, store, cfg: CFG, settings: {}, connectors: [], agents: [] })).map((t) => t.name);
  assert.ok((await names(liveTask("run-1"))).includes("booking_progress"));
  assert.ok(!(await names({ id: "p", input: { read_only: true, live: false } })).includes("booking_progress"));
  const noRecovery = { ...AGENT, access: { ...AGENT.access, workflow_authorization: { ...AGENT.access.workflow_authorization, recovery: undefined } } };
  assert.ok(!(await names(liveTask("run-1"), noRecovery)).includes("booking_progress"));
});

test("without recovery configured, the write-back works as before (no final check needed)", async () => {
  const { dms, factory, store } = setup();
  const agent = { ...AGENT, access: { ...AGENT.access, workflow_authorization: { ...AGENT.access.workflow_authorization, recovery: undefined } } };
  const upd = dataScopeTools({ agent, store, env: {}, task: liveTask("run-1") }).find((t) => t.name === "pv_booking_queue_update");
  const input = { id: Number(ROW), values: { crm_so_no: "SO-TstDlr-2627-001609" }, evidence: "x" };
  assert.equal(await upd.validate(input), null);
  const r = await upd.execute(input, { authorization: await upd.authorize(input) });
  assert.ok(!r.is_error, r.content);
  assert.equal(dms.writes, 1);
  void factory;
});

test("a browser that keeps failing during a live run stops the run and notifies once", async () => {
  const store = createMemoryStore({ liveAuthorizations: [authRow("run-1")] });
  const factory = () => ({ snapshot: async () => { const e = new Error("browser host unreachable"); e.status = 502; throw e; }, status: async () => ({ open: true }) });
  const snap = browserTools({ agent: AGENT, cfg: CFG, store, task: liveTask("run-1"), clientFactory: factory }).find((t) => t.name === "browser_snapshot");
  for (let i = 0; i < 2; i++) assert.doesNotMatch((await snap.execute({})).content, /Stop here/);
  const third = await snap.execute({});
  assert.match(third.content, /failed 3 times in a row\. Stop here/);
  await snap.execute({});
  assert.equal(store._s.notifications.length, 1);
  assert.equal(store._s.notifications[0].event_key, "ai_os.browser.failing:run-1");
});

test("runner: per-task heartbeat with progress, and a Supabase outage is reported to the live run's owner", async () => {
  const { createServer } = await import("../src/index.js");
  const store = createMemoryStore({});
  const server = createServer({ runnerId: "r1", environments: ["agent_host"], concurrency: 1, dbOutageSeconds: 0 }, store, { adapters: {}, edgeAccounts: {} });
  server.running.set("t-live", { agentId: AGENT.id, title: "LIVE: opty:5-X", live: true, progressAt: "2020-01-01T00:00:00.000Z" });
  server.deps.onProgress("t-live");
  await server.taskHeartbeat();
  assert.equal(store._s.beats.length, 1);
  assert.equal(store._s.beats[0].beats[0].id, "t-live");
  assert.ok(store._s.beats[0].beats[0].progress_at > "2020-01-01T00:00:00.000Z");
  store._s.dbDown = true;
  await assert.rejects(server.taskHeartbeat());
  store._s.dbDown = false;
  await server.taskHeartbeat();
  assert.equal(store._s.notifications.length, 1);
  assert.match(store._s.notifications[0].body, /unreachable.*Nothing is retried automatically/s);
  assert.ok(server.stats.last_db_outage);
});

test("GrokBot retries: a payment the DMS shows was not created may be redone (auto-cancel, then an Accessory alert), not a third time, never one with a number", async () => {
  const { store, factory } = setup();
  const led = store._s.ledger;
  led.push({ id: "L1", agent_id: AGENT.id, task_id: "run-1", subject: SUBJECT, kind: "payment", status: "done", detail: {} });
  const { call } = runFor(store, factory, liveTask("run-1"));
  const first = await call("booking_progress", { action: "not_created", step: "payment", evidence: "Payment Details empty: the row was auto-cancelled" });
  assert.ok(!first.is_error, first.content);
  assert.match(first.content, /once more/);
  assert.equal(led[0].status, "cleared");
  // Then a PAN / Accessory alert at payment: OK, fix, + again (a second, different GrokBot retry).
  led.push({ id: "L2", agent_id: AGENT.id, task_id: "run-1", subject: SUBJECT, kind: "payment", status: "done", detail: {} });
  const second = await call("booking_progress", { action: "not_created", step: "payment", evidence: "Accessory required alert; no payment row" });
  assert.ok(!second.is_error, second.content);
  led.push({ id: "L2b", agent_id: AGENT.id, task_id: "run-1", subject: SUBJECT, kind: "payment", status: "done", detail: {} });
  const third = await call("booking_progress", { action: "not_created", step: "payment", evidence: "empty again" });
  assert.equal(third.is_error, true);
  assert.match(third.content, /already retried/);
  led.push({ id: "L3", agent_id: AGENT.id, task_id: "run-0", subject: SUBJECT, kind: "quote", status: "done", detail: { value: "5-9XH8D591" } });
  const q = await call("booking_progress", { action: "not_created", step: "quote", evidence: "not in the list" });
  assert.equal(q.is_error, true);
  assert.match(q.content, /exists/);
  assert.equal(led.find((x) => x.id === "L3").status, "done");
  const none = await call("booking_progress", { action: "not_created", step: "sales_order", evidence: "x" });
  assert.equal(none.is_error, true);
});

test("pre-check refresh: a stale unused READY or a failed pre-check is redone; HOLD, sign-in failures and a user cancel are not", async () => {
  const { precheckNeedsRefresh } = await import("../src/watch.js");
  const now = Date.parse("2026-12-18T10:00:00Z");
  const ago = (h) => new Date(now - h * 3_600_000).toISOString();
  const ready = { status: "completed", output: "VERDICT: READY", created_at: ago(50), finished_at: ago(50) };
  assert.equal(precheckNeedsRefresh(ready, { now }), true);
  assert.equal(precheckNeedsRefresh({ ...ready, created_at: ago(10) }, { now }), false, "still fresh");
  assert.equal(precheckNeedsRefresh(ready, { now, used: true }), false, "already used by a live run");
  assert.equal(precheckNeedsRefresh({ ...ready, output: "VERDICT: HOLD: someone else's quote" }, { now }), false);
  const failed = { status: "failed", error: "browser timeout", created_at: ago(2), finished_at: ago(1) };
  assert.equal(precheckNeedsRefresh(failed, { now }), true);
  assert.equal(precheckNeedsRefresh({ ...failed, finished_at: ago(0.2) }, { now }), false, "wait 30 minutes");
  assert.equal(precheckNeedsRefresh({ ...failed, error: "DMS sign-in failed: wrong password" }, { now }), false);
  assert.equal(precheckNeedsRefresh(failed, { now, recentCount: 3 }), false, "at most 3 a day");
  assert.equal(precheckNeedsRefresh({ status: "cancelled", error: "cancelled by user", finished_at: ago(5) }, { now }), false);
  assert.equal(precheckNeedsRefresh({ status: "running", created_at: ago(5) }, { now }), false);
});

test("queue continuity: a DMS session conflict is looked at again every 15 minutes; business holds stay; capped per day", async () => {
  const { precheckNeedsRefresh, sessionStoppedRun, SESSION_RETRIES_A_DAY } = await import("../src/watch.js");
  const now = Date.parse("2026-12-18T10:00:00Z");
  const ago = (m) => new Date(now - m * 60_000).toISOString();
  const sessionHold = { status: "completed", output: "…\nVERDICT: HOLD - Siebel Session Warning (another session is active); need your ok before clicking \"here\"", created_at: ago(40), finished_at: ago(30) };
  assert.equal(precheckNeedsRefresh(sessionHold, { now }), true);
  assert.equal(precheckNeedsRefresh({ ...sessionHold, finished_at: ago(5) }, { now }), false, "waits 15 minutes");
  assert.equal(precheckNeedsRefresh(sessionHold, { now, recentCount: 3 }), true, "not limited to 3 a day");
  assert.equal(precheckNeedsRefresh(sessionHold, { now, recentCount: SESSION_RETRIES_A_DAY }), false, "but capped");
  assert.equal(precheckNeedsRefresh({ ...sessionHold, output: "VERDICT: HOLD - Pick Product opened, VC wrong" }, { now }), false, "business hold stays");
  assert.equal(precheckNeedsRefresh({ ...sessionHold, output: "VERDICT: HOLD - someone else's quote" }, { now }), false);
  // A READY pre-check already used by an automatic booking.
  const used = { status: "completed", output: "VERDICT: READY", created_at: ago(90), finished_at: ago(85) };
  const stopped = { status: "completed", output: "Stopped: the page showed a Siebel Session Warning; I did not click here.", finished_at: ago(20) };
  assert.equal(precheckNeedsRefresh(used, { now, used: true, liveRun: stopped }), true, "session-stopped booking is picked up again");
  assert.equal(precheckNeedsRefresh(used, { now, used: true, liveRun: { ...stopped, finished_at: ago(5) } }), false);
  assert.equal(precheckNeedsRefresh(used, { now, used: true, liveRun: { ...stopped, output: "Stopped: Pick Product opened" } }), false);
  assert.equal(precheckNeedsRefresh(used, { now, used: true, liveRun: { ...stopped, status: "failed" } }), false, "failed runs belong to booking recovery");
  assert.equal(precheckNeedsRefresh(used, { now, used: true, liveRun: { ...stopped, status: "running" } }), false);
  assert.equal(sessionStoppedRun(null, { now }), false);
});

test("queue continuity: a booking that stops on a GrokBot hold is held and the queue moves on; completed, session and duplicate cases are not held", async () => {
  const { createFakeDb } = await import("./fakeDb.js");
  const { createQueueWatcher, holdApplies } = await import("../src/watch.js");
  const agent = { ...AGENT, access: { ...AGENT.access, watch: [{ scope: "pv_booking_queue", fingerprint_columns: ["crm_opty_id", "child_vc"], subject_column: "crm_opty_id", subject_prefix: "opty", precheck: false }] } };
  const done = "2026-12-18T08:52:00Z";
  const db = createFakeDb({
    booking_temp: [
      { id: 8456, ev_pv: "PV", crm_so_no: null, crm_opty_id: "5-9XHGXI0X", child_vc: "54972624AL3R" },
      { id: 8457, ev_pv: "PV", crm_so_no: "SO-TstDlr-2627-001610", crm_opty_id: "5-9XHGXI8H", child_vc: "54845425AL3R" },
      { id: 8458, ev_pv: "PV", crm_so_no: null, crm_opty_id: "5-9XHGXIBC", child_vc: "V" },
    ],
    ai_os_tasks: [
      { id: "t1", status: "completed", output: "Stopped: Pick Product opened, so the VC is wrong.", finished_at: done },
      { id: "t2", status: "completed", output: "Booked SO-TstDlr-2627-001610.", finished_at: done },
      { id: "t3", status: "completed", output: "Stopped: Siebel Session Warning, another session is active.", finished_at: done },
    ],
    ai_os_live_approvals: [
      { task_id: "t1", agent_id: agent.id, subject: "opty:5-9XHGXI0X", source: "auto", row_key: "8456", notified_at: null },
      { task_id: "t2", agent_id: agent.id, subject: "opty:5-9XHGXI8H", source: "auto", row_key: "8457", notified_at: null },
      { task_id: "t3", agent_id: agent.id, subject: "opty:5-9XHGXIBC", source: "auto", row_key: "8458", notified_at: null },
    ],
    ai_os_queue_holds: [],
  }, { unique: { ai_os_watch_seen: "agent_id,scope,row_key,fingerprint", ai_os_queue_holds: "agent_id,scope,row_key" } });
  db.rpc = async () => ({ data: null, error: null });
  const store = createMemoryStore({ agents: [agent], client: db });
  const w = createQueueWatcher({ store, env: {}, log: { warn(m) { throw new Error(m); } } });
  const r = await w.tick();
  assert.equal(r.live, 3);
  const holds = db.tables.ai_os_queue_holds;
  assert.deepEqual(holds.map((h) => h.row_key), ["8456"], "only the business stop is held");
  assert.match(holds[0].reason, /Automatic booking stopped before completion: Stopped: Pick Product/);
  assert.deepEqual(holds[0].snapshot, { crm_opty_id: "5-9XHGXI0X", child_vc: "54972624AL3R" });
  assert.equal(holdApplies(holds[0], db.tables.booking_temp[0]), true);
  assert.equal(holdApplies(holds[0], { ...db.tables.booking_temp[0], child_vc: "54972724AR5R" }), false, "lifts when the CRM VC changes (GrokBot rule)");
  assert.ok(store._s.activity.some((a) => a.action === "queue.held" && a.entity_id === "8456"));
  // An already-held row does not stop the watcher (duplicate hold is ignored).
  db.tables.ai_os_live_approvals.push({ task_id: "t1", agent_id: agent.id, subject: "opty:5-9XHGXI0X", source: "recovery", row_key: "8456", notified_at: null });
  assert.equal((await w.tick()).live, 1);
  assert.equal(db.tables.ai_os_queue_holds.length, 1);
});

test("queue continuity: the watcher redoes a session-conflict pre-check while automatic booking is on", async () => {
  const { createFakeDb } = await import("./fakeDb.js");
  const { createQueueWatcher } = await import("../src/watch.js");
  const agent = { ...AGENT, access: { ...AGENT.access,
    workflow_authorization: { ...AGENT.access.workflow_authorization, automation: { enabled: true, hours: { tz: "Asia/Kolkata" } } },
    watch: [{ scope: "pv_booking_queue", fingerprint_columns: ["crm_opty_id", "child_vc"], subject_column: "crm_opty_id", subject_prefix: "opty" }] } };
  const old = new Date(Date.now() - 40 * 60_000).toISOString();
  const db = createFakeDb({
    booking_temp: [{ id: 8459, ev_pv: "PV", crm_so_no: null, crm_opty_id: "5-9XHGXIE6", child_vc: "V" }],
    ai_os_tasks: [], ai_os_queue_holds: [], ai_os_live_approvals: [],
  }, { unique: { ai_os_watch_seen: "agent_id,scope,row_key,fingerprint" } });
  db.rpc = async (name) => ({ data: name === "ai_os_within_hours" ? true : null, error: null });
  const store = createMemoryStore({ agents: [agent], client: db });
  const w = createQueueWatcher({ store, env: {}, log: { warn() {} } });
  await w.tick();
  const first = db.tables.ai_os_tasks[0];
  Object.assign(first, { status: "completed", output: "VERDICT: HOLD - Siebel Session Warning (another session is active)", created_at: old, finished_at: old });
  const r = await w.tick();
  assert.equal(r.refreshed, 1);
  assert.equal(db.tables.ai_os_tasks.length, 2);
  assert.match(db.tables.ai_os_tasks[1].title, /Pre-check \(read-only\)/);
  assert.ok(store._s.activity.some((a) => a.action === "queue.precheck_refreshed" && /DMS session was busy/.test(a.summary)));
});
