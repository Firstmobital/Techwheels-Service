// The bodyshop invoice employee (DBL-0373): the script does the work, a new DMS message is learned once, and nothing
// that cannot be taken back happens twice or on a wrong amount. The fake DMS answers like browser-host/src/invoice.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOTH_LABOUR, CAMPAIGN, bodyshopInvoiceTools, checkRule, endInvoiceRun, findRule, insurerFor, invoiceTask, isoDate, person, runInvoiceScript } from "../src/tools/bodyshopInvoice.js";
import { buildToolset } from "../src/tools/index.js";
import { runTask } from "../src/harness.js";

const HOST = "evcarsdms.inservices.tatamotors.com";
const START = `https://${HOST}/siebel/app/workshop/enu?SWECmd=Start`;
const agent = { id: "e7", name: "EV Invoice", provider: "Claude Code", execution_environment: "agent_host", access: { bodyshop_invoice: true, operations: ["read"], browser: { allowed_hosts: [HOST], start_url: START, credentials: ["b", "p", "m"], login: { credential: "b" } } } };
const task = { id: "t-1", title: "Invoice", instruction: "x", kind: "event", agent_id: "e7", status: "running", runner_id: "r", input: { invoice_card_id: 931 } };
const cfg = { env: { AI_OS_BROWSER_URL: "http://host", BROWSER_HOST_TOKEN: "x" } };
const JC = "JC-MbtPlt-JP2-2627-093101";
const HDFC = { account: "HDFC ERGO GENERAL INSURANCE COMPANY LTD.", gstin: "08AABCL5045N1Z8", pan: "AABCL5045N", app_words: ["hdfc"], sr_match: "HDFC", address_search: "a*", address_match: "a" };
const RULES = [
  { id: 1, step: "close", message: "choose an appropriate reason under service exempt field", actions: [{ op: "set_field", tab: "Performed Jobs", label: "Service Exempt Reason", value: "Accident Repair" }] },
  { id: 2, step: "close", message: "please click on the fetch campaign button", actions: [{ op: "click", button: "Job Card Details:Fetch Campaign" }] },
  { id: 3, step: "close", message: "please update the applicable campaign status", actions: [{ op: "ask_staff", ...CAMPAIGN }, { op: "campaign" }] },
];
const EXEMPT = "Vehicle’s scheduled service is pending. To continue, choose an appropriate reason under Service Exempt field for not completing the service(SBL-EXL-00151)";

// refusals: what the DMS says to each try to close; gone once `fixed` says so.
function world({ job = {}, dms = {}, refusals = [], rules = RULES, ledger = {} } = {}) {
  const log = [], saved = [], notes = [], files = [], added = [];
  const d = { status: "Open", labour: 0, parts: 23230, job_entry: false, parts_entry: true, insurer: "ILG", first: "TEST", last: "ONE", contact: "TEST ONE", account: "", payment: "CASH", gstin: "", invoices: [], irn: "", accounts: [], qc: [{ TM_Sub_Type: "Repair QC", Status: "Done" }],
    jobs: [], fields: {}, campaign: null, signed: null, ...dms };
  const total = () => d.labour + d.parts;
  const facts = () => ({ status: d.status, labour: d.labour, parts: d.parts, total: total(), job_entry: d.job_entry, parts_entry: d.parts_entry });
  const steps = {
    open: () => ({ found: true, jc: JC, sr: { number: "SR-1", insurer: d.insurer, first: d.first, last: d.last }, ...facts(), qc: d.qc, invoices: d.invoices, other_invoice_rows: 0, bill: { contact: d.contact, account: d.account, payment: d.payment, gstin: d.gstin }, jobs: structuredClone(d.jobs), phones: "" }),
    sr_insurer: () => { const was = d.insurer; d.insurer = "HDFC ERGO GENERAL"; return { was, now: d.insurer }; },
    bill_to: (b) => { if (!d.accounts.includes(b.account)) return { missing: true }; Object.assign(d, { account: b.account, contact: "", gstin: b.gstin, payment: b.payment }); return {}; },
    account: (b) => { assert.match(b.phone, /^\d{10}$/); d.accounts.push(b.account); return { made: true }; },
    labour: (b) => {
      d.jobs = d.jobs.map((j) => (j.TM_Job_Code_Picked === b.code ? j : { ...j, Status: (b.finished || []).includes(j.TM_Job_Code_Picked) ? "Done" : "Cancelled-NotRequired" }));
      const keep = (b.keep || []).map((k) => ({ TM_Job_Code_Picked: k.code, TM_Remarks: k.remarks, TM_Billing_Type: "PAID", Status: "Done", TM_Extra_Charge: "Rs.550.00" }));
      d.jobs = [...keep, ...d.jobs.filter((j) => j.TM_Job_Code_Picked !== b.code && !(b.keep || []).some((k) => k.code === j.TM_Job_Code_Picked)), { TM_Job_Code_Picked: b.code, TM_Billing_Type: b.billing, Status: "Done", TM_Extra_Charge: `Rs.${b.amount}.00` }];
      if (b.customer) d.jobs.push({ TM_Job_Code_Picked: b.code, TM_Billing_Type: "PAID", Status: "Done", TM_Extra_Charge: `Rs.${b.customer}.00`, TM_Remarks: "CUSTOMER SHARE LABOUR" });
      d.labour = Math.round((b.amount + (b.customer || 0) + 550 * keep.length) * 1.18 * 100) / 100; d.job_entry = false; return { jobs: d.jobs, ...facts() };
    },
    job_entry: (b) => { d.job_entry = b.on; return {}; },
    check_parts: () => facts(),
    parts_done: () => { assert.equal(d.signed, "p"); if (!d.open?.length) d.parts_entry = true; return { open: d.open || [], lines: 12, ...facts() }; },
    pan: (b) => { d.pan = b.pan; return {}; },
    campaign: (b) => { assert.equal(d.signed, "m"); d.campaign = b.done ? "Done" : b.reason; return {}; },
    apply: (b) => { for (const a of b.actions) { if (a.op === "set_field") d.fields[a.label] = a.value; if (a.op === "click") { d.fetched = true; d.jobs.push({ TM_Job_Code_Picked: "960487", TM_Billing_Type: "UPDATION", Status: "New" }); } } return {}; },
    close: () => { const no = refusals.find((r) => !r.fixed(d)); if (no) return { closed: false, messages: [no.says] }; d.status = "Closed"; return { closed: true, ...facts() }; },
    invoice: (b) => { assert.equal(b.total, total()); assert.equal(b.account, d.account); d.made = (d.made || 0) + 1; d.invoices = [{ Invoice_Number: "EMBTAI2627099931", Invoice_Date: "30/12/2026", Status: "New" }]; return { existing: false, invoices: d.invoices }; },
    irn: (b) => { assert.equal(b.total, total()); const existing = !!d.irn; d.irn = d.irn || "a".repeat(64); return { existing, irn: d.irn, status: "Active", comments: "IRN Generated" }; },
    open_invoice: (b) => { assert.equal(b.total, total()); return { irn: "" }; },
    qr_code: () => { d.qr = true; return { made: true }; },
    pdf: () => ({ pdf: Buffer.from("%PDF-1.4 test").toString("base64") }),
    look: () => ({ fields: ["Key No = (empty)"], buttons: ["Performed Jobs:Refresh"], tabs: ["Performed Jobs"] }),
  };
  const client = {
    snapshot: async (id) => ({ title: d.signed === id ? "Siebel eDealer Home" : "Siebel Workshop", frames: [{ text: "", elements: d.signed === id ? [] : ['[0-1] password "Password"'] }], dialogs: [] }),
    act: async (id, b) => {
      log.push(b.action === "siebel_invoice" ? b.step : b.action);
      if (b.action === "goto") { if (/Logoff/.test(b.url)) d.signed = null; return {}; }
      if (b.action === "login") { assert.equal(d.signed, null, "two logins at once"); d.signed = id; return {}; }
      assert.equal(d.signed, id);
      return { data: { messages: [], ...steps[b.step](b) } };
    },
  };
  const state = { ok: true, mode: "live", card_id: 931, reg: "RJ14AI0931", jc: JC.toUpperCase(), customer_name: "TEST ONE", phone: "9800000000", payment_type: "insurance", insurance_company: "HDFC ERGO", labour_customer: 0, labour_insurance: 20000, labour_code: "980016", dealer_code: "D", logins: { manager: "m" }, answers: {}, insurers: [HDFC], ...job };
  const ledgerRows = { ...ledger };
  const store = {
    client: {
      rpc: async (fn, a) => {
        const data = {
          bodyshop_ai_invoice_read: () => structuredClone({ ...state, rules }),
          bodyshop_ai_invoice_note: () => { notes.push(`${a.p_step}: ${a.p_detail}`); },
          bodyshop_ai_invoice_result: () => { saved.push({ status: a.p_status, message: a.p_message, question: a.p_question }); },
          bodyshop_ai_invoice_done: () => { saved.push({ status: "done", ...a }); return { ok: true }; },
          bodyshop_ai_invoice_add_rule: () => { const r = { id: 100 + added.length, step: a.p_step, message: a.p_message, actions: a.p_actions }; added.push(r); rules = [...rules, r]; return { ok: true, rule_id: r.id }; },
          bodyshop_ai_invoice_rule_result: () => { if (!a.p_worked && a.p_rule_id >= 100) rules = rules.filter((r) => r.id !== a.p_rule_id); },
        }[fn]();
        return { data, error: null };
      },
      storage: { from: () => ({ upload: async (path, bytes) => { files.push([path, bytes.length]); return { error: null }; } }) },
    },
    credentialForAgent: async () => ({ username: "u", secret: "s", allowed_hosts: [HOST] }), leaseCredential: async () => ({ granted: true }), releaseCredential: async () => {},
    txnActive: async (s, k) => ledgerRows[k] || null, txnStart: async (r) => { ledgerRows[r.kind] = { status: "started" }; return { id: 1 }; }, txnFinish: async (_i, status) => { assert.ok(["done", "unknown", "cleared"].includes(status), "the ledger knows no status " + status); ledgerRows.consolidated_invoice.status = status; },
  };
  const deps = { agent, cfg, store, task, clientFactory: () => client, wait: async () => {} };
  return { d, log, saved, notes, files, added, deps, state, rules: () => rules, run: () => runInvoiceScript(deps), tools: () => Object.fromEntries(bodyshopInvoiceTools({ agent, task }).map((t) => [t.name, t])) };
}

test("a whole invoice without AI: insurer, account, labour, close, invoice, IRN, PDF, saved on the car", async () => {
  const w = world({ refusals: [{ says: EXEMPT, fixed: (d) => d.fields["Service Exempt Reason"] === "Accident Repair" }] });
  const r = await w.run();
  assert.equal(r.status, "done", r.message);
  assert.equal(w.d.account, "HDFC ERGO GENERAL INSURANCE COMPANY LTD. C/O TEST ONE");
  assert.equal(w.d.made, 1);
  const done = w.saved.find((s) => s.status === "done");
  assert.deepEqual([done.p_number, done.p_date, done.p_amount, done.p_labour], ["EMBTAI2627099931", "2026-12-30", 46830, 23600]);
  assert.match(w.files[0][0], /^D\/service-advisor-bodyshop-docs\/931\/doc_invoice\/\d+_RJ14AI0931_EMBTAI2627099931\.pdf$/);
  assert.equal(w.d.signed, null, "signed out");
  assert.ok(w.log.indexOf("close") < w.log.indexOf("invoice") && w.log.indexOf("invoice") < w.log.indexOf("irn"));
});

test("run again after a stop: the invoice that is there is used, never a second one", async () => {
  const w = world({ dms: { status: "Closed", labour: 23600, job_entry: true, account: `${HDFC.account} C/O TEST ONE`, contact: "", gstin: HDFC.gstin, payment: "CREDIT", invoices: [{ Invoice_Number: "EMBTAI2627099931", Invoice_Date: "30/12/2026", Status: "New" }] } });
  assert.equal((await w.run()).status, "done");
  assert.ok(!w.log.includes("invoice") && !w.log.includes("labour") && !w.log.includes("close"));
  // asked for before, but the DMS shows nothing: a person looks, the button is not pressed again
  const x = world({ ledger: { consolidated_invoice: { status: "unknown" } } });
  const r = await x.run();
  assert.equal(r.status, "staff");
  assert.equal(x.d.made, undefined);
});

test("a campaign: staff is asked for the reason, then it goes on with the manager login", async () => {
  const refusals = [
    { says: "Please click on the Fetch Campaign Button at  Performed job  tab  to fetch the jobs/Parts from Campaign(SBL-EXL-00151)", fixed: (d) => d.fetched },
    { says: "Please update the Applicable Campaign status as Done or Not Completed and provide Reason before changing the JC Status.", fixed: (d) => d.campaign },
  ];
  const w = world({ refusals });
  const r = await w.run();
  assert.equal(r.status, "staff");
  assert.equal(w.saved[0].question.key, "campaign_reason");
  assert.equal(w.d.made, undefined);
  w.state.answers.campaign_reason = "Manpower not available";
  assert.equal((await w.run()).status, "done");
  assert.equal(w.d.campaign, "Manpower not available");
  assert.equal(w.d.jobs.find((j) => j.TM_Job_Code_Picked === "960487").Status, "Cancelled-NotRequired");
  const y = world({ refusals, job: { answers: { campaign_reason: "Campaign work is done" } } });
  assert.equal((await y.run()).status, "done");
  assert.equal(y.d.campaign, "Done");
  assert.equal(y.d.jobs.find((j) => j.TM_Job_Code_Picked === "960487").Status, "Done");
});

test("a new message goes to the AI once; the rule it writes finishes this car and the next one", async () => {
  const says = "Please enter the Key No before closing the Job Card(SBL-EXL-00151)";
  const refusals = [{ says, fixed: (d) => d.fields["Key No"] === "NA" }];
  const w = world({ refusals });
  const r = await w.run();
  assert.equal(r.status, "unknown");
  assert.match(r.instruction, /Key No before closing/);
  assert.equal(w.saved.length, 0);
  const t = w.tools();
  assert.match((await t.look_at_dms.execute({ tab: "Performed Jobs" })).content, /Key No/);
  assert.equal((await t.try_rule.execute({ message: "completely different words", actions: [{ op: "save" }], why: "guess" })).is_error, true);
  const ok = await t.try_rule.execute({ message: "please enter the key no before closing", actions: [{ op: "set_field", tab: "Performed Jobs", label: "Key No", value: "NA" }], why: "The key number is asked." });
  assert.match(ok.content, /The invoice is made/);
  assert.equal(w.d.made, 1);
  assert.equal(w.d.signed, null);
  assert.match((await t.try_rule.execute({ message: "please enter the key no before closing", actions: [{ op: "save" }], why: "again" })).content, /not waiting/);
  await endInvoiceRun(task.id);
  const next = world({ refusals, rules: w.rules() });
  assert.equal((await next.run()).status, "done"); // the same message: no AI
});

test("a rule that does not help is switched off; without an answer the car goes to staff", async () => {
  const w = world({ refusals: [{ says: "Something is wrong with this card today", fixed: () => false }] });
  assert.equal((await w.run()).status, "unknown");
  const bad = await w.tools().try_rule.execute({ message: "something is wrong with this card", actions: [{ op: "save" }], why: "try saving" });
  assert.equal(bad.is_error, true);
  assert.equal(w.rules().length, RULES.length);
  await endInvoiceRun(task.id);
  assert.equal(w.saved.at(-1).status, "staff");
  assert.equal(w.d.made, undefined);
  assert.equal(w.d.signed, null);
});

test("it never bills what is not certain", async () => {
  const cases = [
    [{ job: { labour_insurance: null } }, "staff", /labour amount/],
    [{ job: { labour_customer: 5000 } }, "staff", /One bill or two/],
    [{ job: { labour_customer: 5000, answers: { both_labour: BOTH_LABOUR.choices[1] } } }, "staff", /two separate bills/],
    [{ job: { insurance_company: "Some New Insurer" } }, "staff", /not in the invoice list/],
    [{ job: { payment_type: "cash", labour_customer: 9000, labour_insurance: 0 } }, "staff", /Cash jobs/],
    [{ job: { payment_type: "cash", cash_enabled: true, labour_customer: 9000, labour_insurance: 0 }, dms: { account: "ICICI C/O TEST ONE", contact: "" } }, "staff", /must be the customer/],
    [{ job: { payment_type: "cash", cash_enabled: true, labour_customer: 9000, labour_insurance: 0 }, dms: { payment: "CREDIT" } }, "staff", /payment type CASH/],
    [{ dms: { qc: [] } }, "wait", /QC/],
    [{ dms: { parts_entry: false } }, "wait", /not marked as done/],
    [{ dms: { parts_entry: false }, job: { parts_entry_done: true } }, "wait", /Parts entry/],
    [{ dms: { parts_entry: false, open: ["BUMPER (Open)"] }, job: { parts_entry_done: true, logins: { parts: "p" } } }, "wait", /not issued.*BUMPER/],
    [{ dms: { status: "Closed", labour: 17700, account: `${HDFC.account} C/O TEST ONE`, gstin: HDFC.gstin, payment: "CREDIT", contact: "" } }, "staff", /closed with labour Rs 15,000 .* says Rs 20,000/],
    [{ dms: { status: "Closed", labour: 23600, account: "ICICI C/O TEST ONE", gstin: "08AAACI7904G1ZN", payment: "CREDIT", contact: "" } }, "staff", /bill-to/],
  ];
  for (const [o, status, text] of cases) {
    const w = world(o), r = await w.run();
    assert.equal(r.status, status, r.message);
    assert.match(r.message, text);
    assert.equal(w.d.made, undefined);
    assert.equal(w.saved.length, 1);
  }
});

test("parts entry marked done in the Repair Tracker is ticked in the DMS by the script", async () => {
  const w = world({ dms: { parts_entry: false }, job: { parts_entry_done: true, logins: { parts: "p", manager: "m" } } });
  const r = await w.run();
  assert.equal(r.status, "done", r.message);
  assert.equal(w.log.filter((x) => x === "parts_done").length, 1);
  assert.ok(!w.log.includes("check_parts"));
  assert.equal(w.d.made, 1);
});

test("a cash car is billed to the customer, without IRN, and its copy is saved", async () => {
  const w = world({ job: { payment_type: "cash", cash_enabled: true, insurance_company: "", labour_customer: 9000, labour_insurance: 0 }, dms: { account: "MSME" } });
  const r = await w.run();
  assert.equal(r.status, "done", r.message);
  assert.equal(w.d.made, 1);
  assert.equal(w.d.jobs.at(-1).TM_Billing_Type, "PAID");
  assert.ok(!w.log.includes("irn") && !w.log.includes("bill_to"));
  assert.equal(w.files.length, 1);
});

test("PV: other labour typed on the job card is asked about, then kept or removed; no quality check page is needed", async () => {
  const make = (answers) => world({ job: { kind: "PV", labour_code: "OTFIT", answers }, dms: { qc: null, jobs: [{ TM_Job_Code_Picked: "980016", TM_Remarks: "WHEEL ALIGNMENT", TM_Billing_Type: "PAID", Status: "Done", TM_Extra_Charge: "Rs.550.00" }] } });
  let w = make({}), r = await w.run();
  assert.equal(r.status, "staff");
  assert.match(r.message, /WHEEL ALIGNMENT Rs 550/);
  w = make({ other_labour: "Keep it on the invoice" }); r = await w.run();
  assert.equal(r.status, "done", r.message);
  assert.equal(w.d.labour, 24249); // (20000 + 550) + 18%
  w = make({ other_labour: "Remove it" }); r = await w.run();
  assert.equal(r.status, "done", r.message);
  assert.equal(w.d.labour, 23600);
});

test("both labour amounts on one bill, when staff says so", async () => {
  const w = world({ job: { labour_insurance: 13000, labour_customer: 750, answers: { both_labour: BOTH_LABOUR.choices[0] } } });
  const r = await w.run();
  assert.equal(r.status, "done", r.message);
  assert.equal(w.d.labour, 16225); // (13000 + 750) + 18%
  assert.deepEqual(w.d.jobs.map((j) => [j.TM_Billing_Type, j.TM_Extra_Charge]), [["INSURANCE", "Rs.13000.00"], ["PAID", "Rs.750.00"]]);
});

test("check mode looks and changes nothing", async () => {
  const w = world({ job: { mode: "check" } });
  const r = await w.run();
  assert.equal(r.status, "checked");
  assert.match(r.message, /980016 of Rs 20,000.*C\/O TEST ONE/s);
  assert.deepEqual(w.log.filter((x) => !["goto", "login"].includes(x)), ["open"]);
});

test("what an AI rule may not do", () => {
  const rule = (actions, message = "please fill the new field") => checkRule({ message, actions });
  assert.equal(rule([{ op: "set_field", tab: "Performed Jobs", label: "Key No", value: "NA" }]), null);
  for (const label of ["Account", "GSTIN", "PAN", "Final Labour Amt", "Payment Type", "Status", "Insurance Co", "Customer Approval Status"]) assert.match(rule([{ op: "set_field", label, value: "x" }]), /may not be set/, label);
  assert.match(rule([{ op: "campaign" }]), /Unknown action/);
  assert.match(rule([{ op: "invoice" }]), /Unknown action/);
  assert.match(rule([{ op: "save" }], "close RJ14AB1234 first please"), /leave out/);
  assert.match(rule([{ op: "save" }], "short"), /12 characters/);
  assert.match(rule([{ op: "ask_staff", key: "Bad Key", question: "Why was it not done?" }]), /key/);
});

test("a DMS that is down is tried again later, never given to the AI", async () => {
  const w = world();
  const client = w.deps.clientFactory();
  const down = { ...w.deps, clientFactory: () => ({ ...client, act: async () => ({}), snapshot: async () => ({ title: "tatamotors.com | 504: Gateway time-out", frames: [{ text: "Gateway time-out Error code 504", elements: [] }] }) }) };
  assert.equal((await runInvoiceScript(down)).status, "wait");
  const slow = { ...w.deps, clientFactory: () => ({ ...client, act: async () => { throw new Error("page.goto: Timeout 60000ms exceeded."); } }) };
  assert.equal((await runInvoiceScript(slow)).status, "wait");
  assert.deepEqual(w.saved.map((s) => s.status), ["wait", "wait"]);
});

test("small readers", () => {
  assert.equal(person("Mr. RAVI  TESTWALA"), "RAVI TESTWALA");
  assert.equal(isoDate("28/12/2026"), "2026-12-28");
  assert.equal(isoDate(""), null);
  assert.equal(insurerFor([HDFC], "HDFC ERGO ").account, HDFC.account);
  assert.equal(insurerFor([HDFC, { ...HDFC }], "HDFC"), null); // two answers are no answer
  assert.equal(findRule(RULES, "close", [EXEMPT]).id, 1);
  assert.equal(findRule(RULES, "irn", [EXEMPT]), null);
});

test("the employee gets only the three learning tools, and the AI is not started when the script is enough", async () => {
  assert.equal(invoiceTask(agent, { input: {} }), false);
  const tools = await buildToolset({ agent: { ...agent, tools: ["browser"] }, task, store: {}, cfg, settings: {}, connectors: [{ id: "b", key: "browser", kind: "browser", enabled: true }], agents: [] });
  assert.deepEqual(tools.map((t) => t.name), ["look_at_dms", "try_rule", "ask_staff"]);
  const updates = [];
  const store = {
    getAgent: async () => ({ ...agent, access: { bodyshop_invoice: true } }), getTask: async () => task, getSettings: async () => ({}), setAgentStatus: async () => {}, log: async () => {},
    updateTask: async (_id, p) => { updates.push(p); return true; },
  };
  await runTask(task, { store, cfg, adapters: {}, runInvoice: async () => ({ status: "done", output: "DONE: Invoice X" }) }); // no AI adapter exists here
  assert.equal(updates.at(-1).status, "completed");
  assert.equal(updates.at(-1).output, "DONE: Invoice X");
});

test("the billing login may not change the bill-to: the workshop login does that one step", async () => {
  const make = (job) => { // the DMS allows it only for the login "a"
    const w = world({ job });
    const client = w.deps.clientFactory();
    w.deps.clientFactory = () => ({ ...client, act: async (id, b) => { if (b.step === "bill_to" && w.d.accounts.includes(b.account) && id !== "a") throw new Error('The field "Account" is locked.'); if (b.step === "job_entry" && id !== "a") return { data: { job_entry: false, messages: [] } }; return client.act(id, b); } });
    return w;
  };
  const w = make({ logins: { manager: "m", adviser: "a" } });
  const r = await w.run();
  assert.equal(r.status, "done", r.message);
  assert.equal(w.d.account, `${HDFC.account} C/O TEST ONE`);
  assert.equal(w.d.signed, null, "signed out");
  const x = make({});
  const s = await x.run();
  assert.equal(s.status, "staff");
  assert.match(s.message, /set Account "HDFC ERGO/);
});

test("no labour at all: no labour line is asked for, the parts are billed", async () => {
  const w = world({ job: { labour_insurance: 0, labour_customer: 0 } });
  const r = await w.run();
  assert.equal(r.status, "done", r.message);
  assert.ok(!w.log.includes("labour"));
  assert.equal(w.saved.find((s) => s.status === "done").p_amount, 23230);
});

test("a labour line that waits for an approval is settled when there is no labour; the workshop login opens job entry", async () => {
  const w = world({ job: { labour_insurance: 0, labour_customer: 0, logins: { manager: "m", adviser: "a" } }, dms: { job_entry: true, jobs: [{ TM_Job_Code_Picked: "980016", TM_Billing_Type: "PAID", Status: "Cancelled-NotRequired", TM_Extra_Charge: "Rs.0.00", TM_Additional_JC_Status: "Requested" }] } });
  const client = w.deps.clientFactory();
  w.deps.clientFactory = () => ({ ...client, act: async (id, b) => {
    if (b.step === "labour") {
      if (id !== "a") throw new Error('"Job Entry Complete?" is locked.');
      w.log.push("labour"); w.d.jobs[0].TM_Additional_JC_Status = "Rejected"; w.d.job_entry = false;
      return { data: { jobs: structuredClone(w.d.jobs), labour: 0, messages: [] } };
    }
    return client.act(id, b);
  } });
  const r = await w.run();
  assert.equal(r.status, "done", r.message);
  assert.ok(w.log.includes("labour"));
  assert.equal(w.d.job_entry, true);
});

test("the DMS refuses the invoice: nothing was made, and it may be asked for again", async () => {
  const w = world({});
  const client = w.deps.clientFactory();
  let no = true;
  w.deps.clientFactory = () => ({ ...client, act: async (id, b) => (b.step === "invoice" && no ? { data: { invoices: [], messages: ['Please regenerate the prices by clicking on "Get Price All" button before generating the Invoice(SBL-EXL-00151)'] } } : client.act(id, b)) });
  const r = await w.run();
  assert.equal(r.status, "staff");
  assert.match(r.message, /No invoice was made/);
  no = false;
  w.deps.store.txnActive = async () => null;
  assert.equal((await w.run()).status, "done");
});
