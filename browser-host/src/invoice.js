// Making the invoice of ONE accident job card in the Tata workshop DMS (Siebel Open UI). DBL-0373.
// docs/ai-os-platform/BODYSHOP_INVOICE_EMPLOYEE.md
//
// Fixed steps only. Each one checks that the right job card is open before it writes, and gives back what the DMS shows.
// Two steps cannot be taken back here (invoice, irn): both first prove that everything is as the caller expects.
// "apply" runs the small actions of a learned rule; what a rule may touch is limited below, whatever the caller sends.
import { idle, siebelStep } from "./siebel.js";

const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const fail = (m) => { throw new Error(m); };
const need = (v, name, max = 160) => { const s = squash(v); if (!s || s.length > max) fail(`${name} is missing or too long.`); return s; };
const quote = (s) => String(s).replace(/["\\]/g, "\\$&");
const exact = (s) => new RegExp(`^\\s*${String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i"); // the CRM keeps job card numbers in capitals
export const rupees = (s) => { const t = String(s ?? "").replace(/[^0-9.-]/g, "").replace(/^\.+/, ""); return t === "" || !Number.isFinite(Number(t)) ? null : Number(t); };
const JC = /^JC-[A-Za-z0-9]+-[A-Za-z0-9]+-\d{4}-\d{4,8}$/i;

// ── what a learned rule may touch ──
// Who pays, how much, the tax number, the insurer, the job lines and the approvals are never changed by a rule.
const RULE_NEVER_FIELD = /account|contact|gstin|\bpan\b|payment|amt|amount|price|discount|rate list|\btds|tcs|irn|invoice|labour|parts|insur|deprec|billing|approv|chassis|reg(istration)? no|job card|service request no|^status$|kms|complete\?/i;
const RULE_BUTTONS = ["Job Card Details:Fetch Campaign", "Job Card Details:Validate Go Green Certificate", "Performed Jobs:Refresh", "Performed Jobs:Calculate Price-All Jobs"];
const RULE_TABS = ["Performed Jobs", "Job Card Invoice", "More Info", "Job Card Parts", "Activity Quality Check", "Delay PNA Details", "Activities", "Attachments"];
export function checkRuleAction(a) {
  if (!a || typeof a !== "object") return "An action must be an object.";
  if (a.op === "set_field") {
    if (!RULE_TABS.includes(a.tab)) return `Unknown tab. Use one of: ${RULE_TABS.join(", ")}.`;
    if (!squash(a.label) || !squash(a.value) || squash(a.value).length > 120) return "set_field needs a label and a short value.";
    if (RULE_NEVER_FIELD.test(a.label)) return `"${squash(a.label)}" may not be changed by a rule. Ask staff.`;
    return null;
  }
  if (a.op === "click") return RULE_BUTTONS.includes(a.button) ? null : `This button may not be clicked by a rule. Allowed: ${RULE_BUTTONS.join(", ")}.`;
  if (a.op === "open_tab") return RULE_TABS.includes(a.tab) ? null : `Unknown tab. Use one of: ${RULE_TABS.join(", ")}.`;
  if (["save", "reload"].includes(a.op)) return null;
  if (a.op === "wait") return Number(a.seconds) >= 1 && Number(a.seconds) <= 30 ? null : "wait needs 1 to 30 seconds.";
  return `Unknown action "${squash(a.op)}".`;
}

// ── small helpers ──
const tab = async (page, name) => {
  const t = page.locator("[role=tab]:visible", { hasText: exact(name) }).first();
  if (!(await t.count())) fail(`The tab "${name}" was not found.`);
  await t.click({ timeout: 15_000 });
  await idle(page, 60_000);
};
const field = (page, label) => page.locator(`input[aria-label="${quote(label)}"]:visible, textarea[aria-label="${quote(label)}"]:visible`).first();
const read = async (page, label) => { const f = field(page, label); return (await f.count()) ? squash(await f.inputValue()) : null; };
const press = async (page, name, max = 60_000) => {
  const b = page.locator(`button[aria-label="${quote(name)}"]:visible`).first();
  if (!(await b.count())) fail(`The button "${name}" was not found.`);
  if (await b.isDisabled()) fail(`The button "${name}" is switched off.`);
  await b.click({ timeout: 15_000 });
  await idle(page, max);
};
const save = async (page) => { await page.keyboard.press("Control+s"); await page.waitForTimeout(800); await idle(page, 60_000); };
const undo = async (page) => { await page.keyboard.press("Control+u"); await idle(page).catch(() => {}); };
async function write(page, label, value) {
  const f = field(page, label);
  if (!(await f.count())) fail(`The field "${label}" was not found.`);
  if (squash(await f.inputValue()) === squash(value)) return false;
  if (!(await f.isEditable())) fail(`The field "${label}" is locked.`);
  await f.click({ timeout: 10_000 });
  await f.fill(String(value), { timeout: 10_000 });
  await page.keyboard.press("Tab");
  await idle(page);
  return true;
}
// The words of every message the DMS raised while fn ran. Questions are dismissed by the browser host.
async function messages(s, fn) {
  const from = s.dialogs.length ? s.dialogs[s.dialogs.length - 1] : null;
  const value = await fn();
  const at = from ? s.dialogs.indexOf(from) : -1;
  return { value, messages: s.dialogs.slice(at + 1).map((d) => squash(d.message)) };
}
const rowsOf = (page, marker, columns) => page.evaluate(([mark, cols]) => {
  const get = (r, c) => { const x = [...r.cells].find((e) => e.id.endsWith(`_l_${c}`)); return (x?.querySelector("input,textarea")?.value ?? (x?.title || x?.innerText || "")).replace(/\s+/g, " ").trim(); };
  return [...document.querySelectorAll("tr.jqgrow")].filter((r) => r.getBoundingClientRect().height > 1 && [...r.cells].some((c) => c.id.endsWith(`_l_${mark}`)))
    .map((r) => Object.fromEntries(cols.map((c) => { const v = get(r, c); return [c, /^\d+_s_\d+_l_/.test(v) ? "" : v]; })));
}, [marker, columns]);
const JOB = ["TM_Job_Code_Picked", "TM_Job_Code_Desc", "TM_Billing_Type", "Status", "TM_Extra_Charge", "TM_Depreciation_Percent", "TM_Invoice_Amount", "TM_Remarks", "TM_Additional_JC_Flag", "TM_Additional_JC_Status"];
// The DMS shows 12 job lines at a time. When there are more, only the ones that are not cancelled are listed.
const jobApplet = (page) => page.locator(".siebui-applet:visible", { has: page.locator('button[aria-label="Performed Jobs:Query"]:visible') }).last();
async function liveLines(page, again = false) {
  const q = page.locator('button[aria-label="Performed Jobs:Query"]:visible').first();
  if (!(await q.count())) return false;
  const more = /\+\s*$/.test(await jobApplet(page).locator(".siebui-row-counter").last().innerText({ timeout: 5000 }).catch(() => ""));
  if (!more && !again) return false;
  await q.click({ timeout: 15_000 });
  await idle(page);
  const cell = page.locator('td[id$="_l_Status"]:visible').first();
  if (!(await cell.locator("input").count())) { await cell.click({ timeout: 10_000 }); await idle(page); }
  await cell.locator("input").first().fill('<> "Cancelled-NotRequired"');
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  await idle(page, 60_000);
  if (/\+\s*$/.test(await jobApplet(page).locator(".siebui-row-counter").last().innerText({ timeout: 5000 }).catch(() => ""))) fail("This job card has more than 12 open labour lines. Please reduce them in the DMS.");
  return true;
}
const jobs = async (page) => { await liveLines(page); return rowsOf(page, "TM_Job_Code_Picked", JOB); };
const INV = ["Invoice_Number", "Invoice_Date", "Status", "Ex_Showroom_Price", "Account_Name"];
const invoices = async (page) => (await rowsOf(page, "Invoice_Number", INV)).filter((r) => r.Invoice_Number || r.Status);
const live = (list) => list.filter((r) => !/cancel/i.test(r.Status));
// Beside the invoice (EMBTAI2627000000) the DMS lists a helper row with an internal number (7-100000000001).
const numbered = (list) => list.filter((r) => /^[A-Z]{4,}\d{6,}$/.test(r.Invoice_Number));

async function mustBe(page, jc) {
  if (!JC.test(String(jc))) fail("The job card number is not valid.");
  const open = await read(page, "Job Card  #");
  if (squash(open).toUpperCase() !== String(jc).toUpperCase()) fail(`Another job card is open (${open || "none"}). Nothing was changed.`);
}
const totals = async (page) => ({
  status: await read(page, "Status"), labour: rupees(await read(page, "Final Labour Amt")), parts: rupees(await read(page, "Final Parts Amt")), total: rupees(await read(page, "Final Amt")),
  job_entry: await field(page, "Job Entry Complete?").isChecked().catch(() => null), parts_entry: await field(page, "Parts Entry Complete?").isChecked().catch(() => null),
});
const billTo = async (page) => ({ contact: await read(page, "Contact Full Name"), account: await read(page, "Account"), payment: await read(page, "Payment Type"), gstin: await read(page, "GSTIN") });

// Service Request list of one car: accident requests only.
async function findSr(page, reg) {
  await siebelStep(page, { step: "screen", name: "Service Request" });
  const box = page.locator(".siebui-applet:visible", { has: page.locator('button[aria-label$=":Go"]:visible, button[aria-label="Go"]:visible') }).first();
  const vrn = box.locator("input:visible").first();
  await box.waitFor({ timeout: 20_000 });
  const pick = async (re, value) => {
    const all = box.locator("input[aria-label]:visible");
    for (let i = 0; i < (await all.count()); i++) if (re.test(await all.nth(i).getAttribute("aria-label"))) { await all.nth(i).fill(value); await page.keyboard.press("Tab"); await idle(page); return true; }
    return false;
  };
  if (!(await pick(/regist|vrn/i, reg))) { await vrn.fill(reg); await page.keyboard.press("Tab"); await idle(page); }
  if (!(await pick(/service type|sr type/i, "Accident"))) fail("The Service Request search looks different.");
  await box.locator('button[aria-label$=":Go"]:visible, button[aria-label="Go"]:visible').first().click({ timeout: 15_000 });
  await idle(page, 60_000);
}
const dialogGrid = (page) => page.locator(".ui-dialog:visible").last();
// In a pick list: query one column, then give the rows.
async function pickQuery(page, column, value) {
  const d = dialogGrid(page);
  await d.waitFor({ timeout: 40_000 });
  await idle(page, 60_000);
  const q = d.locator('button[aria-label$=":Query"]:visible').first();
  if (await q.count()) { await q.click({ timeout: 30_000 }); await idle(page, 60_000); }
  const cell = d.locator(`td[id$="_l_${column}"]`).first();
  if (!(await cell.count())) fail("The pick list looks different.");
  if (!(await cell.locator("input").count())) { await cell.click({ timeout: 15_000 }); await idle(page); }
  await cell.locator("input").first().fill(value);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  await idle(page, 90_000);
  return d.locator("tr.jqgrow").evaluateAll((rs) => rs.map((r) => [...r.cells].filter((c) => c.id).map((c) => (c.title || c.innerText).replace(/\s+/g, " ").trim()).join(" | ")));
}
const pickOk = async (page, n, column) => {
  const d = dialogGrid(page);
  await d.locator("tr.jqgrow").nth(n).locator(`td[id$="_l_${column}"]`).click({ timeout: 15_000 });
  await idle(page);
  await d.locator('button[aria-label$=":OK"]:visible').first().click({ timeout: 15_000 });
  await idle(page, 60_000);
};
const closeDialogs = async (page) => {
  for (let i = 0; i < 3 && (await page.locator(".ui-dialog:visible").count()); i++) {
    await dialogGrid(page).locator('button[aria-label$=":Cancel"]:visible, button[aria-label$=":Close"]:visible').first().click({ timeout: 5000 }).catch(() => {});
    await idle(page).catch(() => {});
  }
};
const jobRow = (page, code) => page.locator("tr.jqgrow:visible").filter({ has: page.locator(`td[id$="_l_TM_Job_Code_Picked"][title="${quote(code)}"]`) });
// Editing changes how a row looks, so it is found once and then kept by its id.
async function pinned(page, loc) {
  const id = await loc.first().getAttribute("id");
  const table = await loc.first().evaluate((e) => e.closest("table").id);
  return page.locator(`#${table} tr[id="${id}"]`);
}
async function cellWrite(page, row, column, value) {
  const c = row.locator(`td[id$="_l_${column}"]`);
  if (!(await c.count())) fail(`The column "${column}" was not found.`);
  await c.scrollIntoViewIfNeeded().catch(() => {});
  if (!(await c.locator("input,textarea").count())) { await c.click({ timeout: 10_000 }); await idle(page); }
  if (!(await c.locator("input,textarea").count())) fail(`"${column}" is locked.`);
  await c.locator("input,textarea").first().fill(String(value));
  await page.keyboard.press("Tab");
  await idle(page);
}
// Takes a labour line off the bill. A line that waits for an approval is rejected first: once it is cancelled the DMS
// refuses that ("read only field 'Status'").
async function dropLine(page, row) {
  await selectRow(page, row);
  const waits = row.locator('td[id$="_l_TM_Additional_JC_Status"][title="Requested"]');
  if (await waits.count()) {
    await cellWrite(page, row, "TM_Additional_JC_Comment", "Line not required, no labour charged");
    await cellWrite(page, row, "TM_Additional_JC_Status", "Rejected");
    await save(page);
  }
  const status = row.locator('td[id$="_l_Status"]');
  const now = squash(await status.evaluate((e) => e.querySelector("input")?.value ?? e.title ?? e.innerText));
  if (!/^cancel/i.test(now)) { await cellWrite(page, row, "Status", "Cancelled-NotRequired"); await save(page); }
}
const selectRow = async (page, row) => { await row.locator('td[id$="_l_TM_Remarks"]').click({ timeout: 10_000 }); await idle(page); };
async function jobEntry(page, on) {
  await tab(page, "Performed Jobs");
  const b = field(page, "Job Entry Complete?");
  if ((await b.isChecked()) !== on) { await b.click({ timeout: 10_000 }); await idle(page); await save(page); }
  return b.isChecked();
}

// The job card by its number, from the list of all job cards. The list needs the number as the DMS writes it.
async function listCard(page, jc) {
  if (!JC.test(String(jc))) fail("The job card number is not valid.");
  if (!(await page.locator("[role=tab]:visible", { hasText: exact("Order List") }).count())) await openScreen(page, "Order");
  await tab(page, "Order List");
  const q = page.locator('button[aria-label="Job Cards:Query"]:visible').first();
  if (await q.count()) { await q.click({ timeout: 15_000 }); await idle(page); }
  const cell = page.locator('td[id$="_l_Order_Number"]').first();
  if (!(await cell.locator("input").count())) { await cell.click({ timeout: 15_000 }); await idle(page); }
  await cell.locator("input").first().fill(jc);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  await idle(page, 60_000);
}
// The parts of one job card, with prices as they are now (parts login).
async function openParts(page, jc) {
  await listCard(page, jc);
  await tab(page, "Job Card Parts");
  await mustBe(page, jc);
  await press(page, "Line Items:Validate", 90_000);
  await press(page, "Line Items:Get Price All", 120_000);
}
// Every part line, page by page. All or an error: a line that was not read could be one that is not issued.
async function partLines(page) {
  const marker = "TM_Part_Description";
  const table = await page.evaluate((m) => [...document.querySelectorAll(`td[id$="_l_${m}"]`)].find((c) => c.getBoundingClientRect().height > 1)?.closest("table")?.id || null, marker);
  if (!table) return [];
  const base = table.replace(/_l$/, "");
  const first = page.locator(`#first_pager_${table}:not(.ui-state-disabled) span`).first();
  if (await first.count()) { await first.click({ timeout: 10_000 }); await idle(page); }
  const seen = new Map();
  let all = null;
  for (let i = 0; i < 60; i++) {
    for (const l of await rowsOf(page, marker, ["Line_Number", marker, "Status"])) seen.set(l.Line_Number, l);
    const m = /-\s*(\d+) of (\d+)(\+?)/.exec(await page.locator(`#${base}_rc`).innerText().catch(() => ""));
    if (!m) break;
    if (!m[3]) all = Number(m[2]);
    if (m[1] === m[2] && !m[3]) break;
    await page.locator(`#next_pager_${table} span`).first().click({ timeout: 10_000 });
    await page.waitForTimeout(400);
    await idle(page);
  }
  if (all == null || seen.size !== all) fail(`Only ${seen.size} of ${all ?? "?"} part lines could be read.`);
  return [...seen.values()];
}

const invoiceFacts = async (page) => ({ number: await read(page, "Invoice No."), total: rupees(await read(page, "Total Invoice Amount")), irn: await read(page, "IRN"), status: await read(page, "IRN Status"), comments: await read(page, "IRN Comments") });
async function openInvoice(page, { jc, number, total }) {
  const no = need(number, "The invoice number", 40);
  if ((await read(page, "Invoice No.")) !== no) {
    await tab(page, "Job Card Invoice");
    await mustBe(page, jc);
    await page.locator("tr.jqgrow a:visible", { hasText: exact(no) }).first().click({ timeout: 15_000 });
    await idle(page, 60_000);
  }
  const f = await invoiceFacts(page);
  if (f.number !== no || f.total == null || Math.abs(f.total - Number(total)) > 0.5) fail("The open invoice is not the expected one. No IRN was asked for.");
  return f;
}

const OWN_SHARE = "CUSTOMER SHARE LABOUR";

const OPS = {
  // Opens the card of this car and reads everything the script decides on. Changes nothing.
  async open({ page }, { reg, jc }) {
    if (!/^[A-Z0-9]{5,12}$/.test(String(reg))) fail("The car number is not valid.");
    if (!JC.test(String(jc))) fail("The job card number is not valid.");
    await closeDialogs(page);
    await findSr(page, reg);
    // The service requests of the car. EV shows the job card number in that list; PV only shows it in the box below, for the chosen request.
    const rows = page.locator("tr.jqgrow:visible").filter({ has: page.locator('td[id$="_l_SR_Number"]') });
    const link = page.locator("a:visible", { hasText: exact(jc) }).first();
    const text = (r) => r.evaluate((e) => [...e.cells].map((c) => c.title || c.innerText).join(" ¦ ").toUpperCase());
    const count = await rows.count();
    let hit = null;
    for (let i = 0; i < count && !hit; i++) if ((await text(rows.nth(i))).includes(String(jc).toUpperCase())) hit = await pinned(page, rows.nth(i));
    if (hit) { await hit.locator("td").nth(1).click({ timeout: 15_000 }); await idle(page); }
    for (let i = 0; i < count && !hit; i++) {
      const row = await pinned(page, rows.nth(i));
      if (count > 1) { await row.locator("td").nth(1).click({ timeout: 15_000 }); await page.waitForTimeout(500); await idle(page); }
      if (await link.count()) hit = row;
    }
    if (!hit) return { found: false };
    const sr = await hit.evaluate((r) => {
      const g = (re) => { const c = [...r.cells].find((x) => re.test(x.id)); return c ? (c.title || c.innerText).replace(/\s+/g, " ").trim() : ""; };
      return { number: ([...r.cells].map((c) => (c.title || c.innerText).trim()).find((t) => /^SR-/.test(t))) || "", insurer: g(/_l_Insurance_Co$/), first: g(/_l_Contact_First_Name$/), last: g(/_l_Contact_Last_Name$/) };
    });
    await link.click({ timeout: 15_000 });
    await idle(page, 60_000);
    // The PV job card has no quality check page (seen 31 Dec 2026: the DMS bills without it).
    const qcTab = await page.locator("[role=tab]:visible", { hasText: exact("Activity Quality Check") }).count();
    if (!qcTab && !/-JP1-/i.test(jc)) fail("The job card opened without its quality check page.");
    if (qcTab) await tab(page, "Activity Quality Check");
    const qc = !qcTab ? null : await rowsOf(page, "TM_Sub_Type", ["TM_Sub_Type", "Status", "Done"]);
    await tab(page, "Job Card Invoice");
    await mustBe(page, jc);
    if (squash(await read(page, "Vehicle Reg No")).toUpperCase() !== reg) fail("The job card belongs to another car. Nothing was changed.");
    const inv = await invoices(page);
    await tab(page, "More Info");
    const bill = await billTo(page);
    await tab(page, "Performed Jobs");
    return { found: true, jc: await read(page, "Job Card  #"), sr, chassis: await read(page, "Chassis No"), phones: await read(page, "Contact Phones (Res, Off, Mob)"), ...(await totals(page)), qc, invoices: numbered(live(inv)), other_invoice_rows: live(inv).length - numbered(live(inv)).length, bill, jobs: await jobs(page) };
  },

  // One labour line with the whole amount; every other open line becomes "not required", or "Done" when its work was done.
  async labour(s, { jc, code, amount, billing, finished = [], keep: others = [], customer = 0 }) {
    const { page } = s;
    if (!/^[A-Z0-9]{4,12}$/i.test(String(code))) fail("The labour code is not valid.");
    if (!(Number(amount) >= 0) || Number(amount) > 1_000_000) fail("The labour amount is not valid.");
    if (!["INSURANCE", "PAID"].includes(billing)) fail("The billing type is not valid.");
    if (!(Number(customer) >= 0) || Number(customer) > 1_000_000) fail("The customer's labour amount is not valid.");
    // One bill, two payers: the customer's share is a second line of the same code, PAID, known by its remark.
    const keep = customer > 0 ? [...others, { code, remarks: OWN_SHARE }] : others;
    if (await jobEntry(page, false)) fail('"Job Entry Complete?" is locked.'); // no line can be changed while it is ticked
    await mustBe(page, jc);
    if ((await totals(page)).status !== "Open") fail("The job card is not open any more.");
    // keep: other lines staff wants on the invoice, by code and remark. They are not touched.
    const kept = (j) => keep.some((k) => k.code === j.TM_Job_Code_Picked && squash(k.remarks) === squash(j.TM_Remarks));
    const free = (loc) => keep.reduce((l, k) => l.filter({ hasNot: page.locator(`xpath=.//td[contains(@id,"_l_TM_Remarks") and normalize-space(@title)=${JSON.stringify(squash(k.remarks).replace(/"/g, ""))} and ../td[contains(@id,"_l_TM_Job_Code_Picked") and @title=${JSON.stringify(String(k.code))}]]`) }), loc);
    let added = false;
    await liveLines(page);
    // No labour at all (a bill with parts only): every open line is not required, none is made.
    if (!(Number(amount) > 0) && !(customer > 0)) {
      const rest = () => page.locator("tr.jqgrow:visible").filter({ has: page.locator('td[id$="_l_TM_Job_Code_Picked"][title]:not([title=""])') }).filter({ hasNot: page.locator('td[id$="_l_Status"][title^="Cancel"], td[id$="_l_Status"][title^="cancel"]') }).filter({ hasNot: page.locator('td[id$="_l_TM_Billing_Type"][title="UPDATION"]') });
      const left = free(rest());
      for (let i = await left.count(); i > 0 && (await left.count()); i--) {
        await dropLine(page, await pinned(page, left));
      }
      if (await left.count()) fail("The DMS did not keep a labour line as not required.");
      // A line that is cancelled already still waits for an answer, and the DMS takes only "Approved" on it. It stays
      // cancelled with Rs 0, and the comment says so.
      const since = new Date().toISOString();
      const asked = page.locator("tr.jqgrow:visible").filter({ has: page.locator('td[id$="_l_TM_Additional_JC_Status"][title="Requested"]') });
      // The list is asked for again from the DMS: the screen keeps showing what was typed even if it was refused.
      const again = async () => {
        await undo(page);
        await press(page, "Performed Jobs:Query");
        await page.keyboard.press("Enter");
        await page.waitForTimeout(800);
        await idle(page, 60_000);
        return asked.count();
      };
      for (let i = 0; i < 5 && (await asked.count()); i++) {
        const row = await pinned(page, asked);
        const amount0 = rupees(await row.locator('td[id$="_l_TM_Extra_Charge"]').getAttribute("title")) || 0;
        if (amount0 !== 0) fail("A cancelled labour line with an amount waits for an approval.");
        await selectRow(page, row);
        await cellWrite(page, row, "TM_Additional_JC_Comment", "Line cancelled, Rs 0, no labour charged");
        await cellWrite(page, row, "TM_Additional_JC_Status", "Approved");
        await save(page);
        if (await again()) {
          const said = [...new Set(s.dialogs.filter((d) => d.at >= since).map((d) => squash(d.message)))].join(" / ");
          fail(`The cancelled labour line that waits for an approval could not be settled.${said ? ` The DMS says: ${said}` : ""}`);
        }
      }
    } else {
    // Only a cancelled line is left: EV lets it be used again, PV keeps its status locked and needs a new line.
    const usable = async () => {
      const all = free(jobRow(page, code));
      if (!(await all.count())) return false;
      if (await all.filter({ hasNot: page.locator('td[id$="_l_Status"][title^="Cancel"]') }).count()) return true;
      const old = await pinned(page, all);
      await selectRow(page, old);
      const c = old.locator('td[id$="_l_Status"]');
      if (!(await c.locator("input").count())) { await c.click({ timeout: 10_000 }); await idle(page); }
      const ok = (await c.locator("input").count()) > 0 && (await c.locator("input").first().isEditable());
      if (!ok) await undo(page);
      return ok;
    };
    if (!(await usable())) {
      await press(page, "Performed Jobs:New");
      const row = await pinned(page, page.locator("tr.jqgrow:visible").filter({ has: page.locator('td[id$="_l_Defect_Num"]') }));
      for (const [c, v] of [["Defect_Num", "ACR"], ["TM_Billing_Type", billing], ["TM_Job_Code_Picked", code], ["TM_Remarks", "ACCIDENTAL LABOUR"]]) await cellWrite(page, row, c, v);
      await save(page);
      added = true;
    }
    // The code may be there more than once: one line gets the whole amount, the others are not required.
    const open = free(jobRow(page, code)).filter({ hasNot: page.locator('td[id$="_l_Status"][title^="Cancel"]') });
    const row = await pinned(page, (await open.count()) ? open : free(jobRow(page, code)));
    for (let i = (await open.count()) - 1; i > 0; i--) {
      await dropLine(page, await pinned(page, open.nth(i)));
    }
    await selectRow(page, row);
    const now = await row.evaluate((r, cols) => Object.fromEntries(cols.map((c) => { const x = [...r.cells].find((e) => e.id.endsWith(`_l_${c}`)); return [c, (x?.querySelector("input,textarea")?.value ?? (x?.title || x?.innerText || "")).replace(/\s+/g, " ").trim()]; })), JOB);
    if (/^cancel/i.test(now.Status) && now.TM_Remarks !== "ACCIDENTAL LABOUR") await cellWrite(page, row, "TM_Remarks", "ACCIDENTAL LABOUR"); // it said something else before
    if (now.Status !== "Done") await cellWrite(page, row, "Status", "Done");
    if (now.TM_Billing_Type !== billing) await cellWrite(page, row, "TM_Billing_Type", billing);
    if (billing === "INSURANCE" && rupees(now.TM_Depreciation_Percent) !== 100) await cellWrite(page, row, "TM_Depreciation_Percent", "100");
    if (rupees(now.TM_Extra_Charge) !== Number(amount)) await cellWrite(page, row, "TM_Extra_Charge", String(amount));
    await save(page);
    }
    for (const j of await jobs(page)) {
      if (j.TM_Job_Code_Picked === code || !j.TM_Job_Code_Picked || kept(j) || /^cancel/i.test(j.Status)) continue;
      const want = finished.includes(j.TM_Job_Code_Picked) && /UPDATION/i.test(j.TM_Billing_Type) ? "Done" : "Cancelled-NotRequired";
      if (j.Status === want) continue;
      const other = await pinned(page, free(jobRow(page, j.TM_Job_Code_Picked)).filter({ hasNot: page.locator('td[id$="_l_Status"][title^="Cancel"]') }));
      if (want !== "Done") { await dropLine(page, other); continue; }
      await selectRow(page, other);
      await cellWrite(page, other, "Status", want);
      await save(page);
    }
    if (customer > 0) {
      const own = page.locator("tr.jqgrow:visible").filter({ has: page.locator(`td[id$="_l_TM_Remarks"][title="${OWN_SHARE}"]`) }).filter({ has: page.locator(`td[id$="_l_TM_Job_Code_Picked"][title="${quote(code)}"]`) });
      if (!(await own.count())) {
        await press(page, "Performed Jobs:New");
        const fresh = await pinned(page, page.locator("tr.jqgrow:visible").filter({ has: page.locator('td[id$="_l_Defect_Num"]') }));
        for (const [c, v] of [["Defect_Num", "ACR"], ["TM_Billing_Type", "PAID"], ["TM_Job_Code_Picked", code], ["TM_Remarks", OWN_SHARE]]) await cellWrite(page, fresh, c, v);
        await save(page);
      }
      const r = await pinned(page, own);
      await selectRow(page, r);
      const is = (await jobs(page)).find((j) => j.TM_Job_Code_Picked === code && j.TM_Remarks === OWN_SHARE) || {};
      if (is.Status !== "Done") await cellWrite(page, r, "Status", "Done");
      if (is.TM_Billing_Type !== "PAID") await cellWrite(page, r, "TM_Billing_Type", "PAID");
      if (rupees(is.TM_Extra_Charge) !== Number(customer)) await cellWrite(page, r, "TM_Extra_Charge", String(customer));
      await save(page);
    }
    await press(page, "Performed Jobs:Calculate Price-All Jobs", 90_000);
    await save(page);
    return { added, jobs: await jobs(page), ...(await totals(page)) };
  },

  async job_entry({ page }, { jc, on }) { await mustBe(page, jc); const done = await jobEntry(page, on === true); return { job_entry: done, locked: !(await field(page, "Job Entry Complete?").isEnabled()) || (await field(page, "Job Entry Complete?").evaluate((e) => !!e.readOnly || e.getAttribute("aria-readonly") === "true")) }; },

  // Bill to: account + GSTIN + credit. The account must exist and match by its whole name.
  async bill_to({ page }, { jc, account, gstin, payment }) {
    const name = need(account, "The account");
    if (!/^\d{2}[A-Z0-9]{13}$/.test(String(gstin))) fail("The GSTIN is not valid.");
    if (!["CREDIT", "CASH"].includes(payment)) fail("The payment type is not valid.");
    await tab(page, "More Info");
    await mustBe(page, jc);
    // The box may be read-only while its pick list still opens: only its OK button tells if this login may change it.
    if ((await read(page, "Account")) !== name) {
      await tab(page, "Performed Jobs");
      if ((await field(page, "Billing Category").count()) && (await write(page, "Billing Category", "Account"))) await save(page);
      await tab(page, "More Info");
      await mustBe(page, jc);
    }
    for (let i = 0; i < 3 && (await read(page, "Account")) !== name; i++) {
      if (i) { // a refused pick leaves its window open, and that would block the next try
        await closeDialogs(page);
        await undo(page);
        await tab(page, "Performed Jobs");
        await tab(page, "More Info");
        await mustBe(page, jc);
        if ((await read(page, "Account")) === name) break;
      }
      if ((await read(page, "Contact Full Name")) && (await field(page, "Contact Full Name").isEditable())) { await write(page, "Contact Full Name", ""); await save(page); }
      await field(page, "Account").locator("xpath=following-sibling::span[1]").click({ timeout: 15_000 });
      const found = await pickQuery(page, "Name", `"${name}"`);
      if (found.length !== 1) { await closeDialogs(page); return { missing: true, found: found.length }; }
      const ok = dialogGrid(page).locator('button[aria-label$=":OK"]:visible').first();
      if (await ok.isDisabled()) { await closeDialogs(page); await undo(page); fail('The field "Account" is locked.'); } // this login may look, not change
      await ok.click({ timeout: 15_000 });
      await idle(page, 60_000);
      await save(page); // the first try often ends in SBL-DAT-00225; the second one holds
    }
    if ((await read(page, "Account")) !== name) fail((await field(page, "Account").isEditable()) ? "The DMS did not keep the bill-to account." : 'The field "Account" is locked.');
    if (await write(page, "Payment Type", payment)) await save(page);
    if (await write(page, "GSTIN", gstin)) await save(page);
    const bill = await billTo(page);
    await tab(page, "Performed Jobs");
    if ((await field(page, "Billing Category").count()) && (await write(page, "Billing Category", "Account"))) await save(page);
    return { bill };
  },
  async pan({ page }, { jc, pan }) {
    if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(String(pan))) fail("The PAN is not valid.");
    await tab(page, "Job Card Invoice");
    await mustBe(page, jc);
    if (await write(page, "PAN", pan)) await save(page);
    return { pan: await read(page, "PAN") };
  },

  // A new "INSURER C/O CUSTOMER" account with the insurer's GSTIN and Jaipur address.
  async account({ page }, { account, phone, gstin, address_search, address_match }) {
    const name = need(account, "The account");
    if (!/ C\/O /.test(name)) fail("Only an insurer account C/O a customer can be made.");
    if (!/^\d{10}$/.test(String(phone))) fail("A 10-digit phone number is needed for a new account.");
    if (!/^\d{2}[A-Z0-9]{13}$/.test(String(gstin))) fail("The GSTIN is not valid.");
    const want = new RegExp(need(address_match, "The address"));
    await closeDialogs(page);
    await tab(page, "Accounts");
    await tab(page, "Accounts List");
    const shown = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("input[aria-label]")].filter((e) => /^s_2_/.test(e.name) && e.value).map((e) => [e.getAttribute("aria-label"), e.value])));
    const find = async () => {
      const q = page.locator("[name=s_1_1_59_0]");
      if (!(await q.isEditable().catch(() => false))) await press(page, "Account Customers:Query");
      await q.fill(name);
      await q.press("Enter");
      await page.waitForTimeout(800);
      await idle(page, 90_000);
      return shown();
    };
    const menu = async (re) => {
      await press(page, "Account Menu Form");
      await page.locator("a.ui-menu-item-wrapper:visible").filter({ hasText: re }).last().click({ timeout: 15_000 });
      await idle(page, 60_000);
    };
    let a = await find();
    if (a.Name === name && a["Address Line 1"]) return { made: false };
    if (a.Name !== name) {
      await menu(/New Record/);
      if (await page.inputValue("[name=s_2_1_86_0]")) fail("The new account form is not empty. Nothing was typed.");
      for (const [n, v] of [["s_2_1_86_0", name], ["s_2_1_30_0", "141"], ["s_2_1_99_0", String(phone)], ["s_2_1_51_0", "JAIPUR"], ["s_2_1_10_0", gstin]]) { await page.fill(`[name=${n}]`, v); await page.keyboard.press("Tab"); await idle(page); }
      await save(page);
      if ((await shown()).Name !== name) fail("The DMS did not keep the new account.");
    }
    await menu(/Edit Record/);
    await page.locator("[name=s_2_1_89_0]").locator("xpath=following-sibling::span[1]").click({ timeout: 15_000 });
    const rows = await pickQuery(page, "Street_Address", `"${need(address_search, "The address")}"`);
    const n = rows.findIndex((x) => want.test(x.replace(/ \| /g, " ")));
    if (n < 0) { await closeDialogs(page); fail("The insurer's address was not found in the DMS."); }
    const d = dialogGrid(page);
    const mark = async (i) => { await d.locator("tr.jqgrow").nth(i).locator('td[id$="_l_Postal_Code"]').click({ timeout: 15_000 }); await page.waitForTimeout(800); await idle(page); };
    await mark(n);
    // The row that is already marked sometimes leaves "Add" switched off: another row and back switches it on.
    const add = page.locator('button[aria-label="Account Addresses:Add >"]:visible').first();
    if (rows.length > 1 && (await add.isDisabled())) { await mark(n ? 0 : 1); await mark(n); }
    await press(page, "Account Addresses:Add >");
    await press(page, "Account Addresses:Close");
    await save(page);
    a = await shown();
    if (a.Name !== name || !a["Address Line 1"]) fail("The new account has no address yet.");
    return { made: true };
  },

  // The insurer on the service request: picked by the PAN inside the GSTIN, never an "C/O" account.
  async sr_insurer({ page }, { reg, sr, pan, match }) {
    if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(String(pan))) fail("The insurer's PAN is not valid.");
    const re = new RegExp(need(match, "The insurer"), "i");
    await closeDialogs(page);
    await findSr(page, reg);
    const row = await pinned(page, page.locator("tr.jqgrow:visible", { hasText: need(sr, "The service request") }));
    await row.locator("td").nth(1).click({ timeout: 15_000 });
    await idle(page);
    const c = row.locator('td[id$="_l_Insurance_Co"]');
    await c.click({ timeout: 15_000 });
    await idle(page);
    const was = squash(await c.locator("input").first().inputValue());
    if (re.test(was)) { await undo(page); return { was, now: was }; }
    await c.locator("input").first().fill(""); // an old value would filter the pick list to nothing
    await c.locator("input + span").first().click({ timeout: 15_000 });
    let rows = [], n = -1;
    for (const g of [`08${pan}*`, `*${pan}*`]) { rows = await pickQuery(page, "TM_GSTIN", g); n = rows.findIndex((x) => re.test(x) && !/C\/O|A\/C/i.test(x)); if (n >= 0) break; }
    if (n < 0) { await closeDialogs(page); await undo(page); fail("The insurer was not found in the DMS list."); }
    await pickOk(page, n, "Street_Address");
    await save(page);
    return { was, now: await c.evaluate((e) => (e.title || e.querySelector("input")?.value || e.innerText || "").trim()) };
  },

  // Parts login: checks the parts lines and reads their prices again.
  async check_parts({ page }, { jc }) {
    await openParts(page, jc);
    return totals(page);
  },
  // "Parts Entry Complete?" is ticked only when every part line is issued or cancelled; else the open ones are named.
  async parts_done({ page }, { jc }) {
    await openParts(page, jc);
    const lines = await partLines(page);
    const open = lines.filter((l) => !/^(shipped|cancelled)$/i.test(l.Status));
    const box = field(page, "Parts Entry Complete?");
    if (open.length || (await box.isChecked())) return { open: open.map((l) => `${l.TM_Part_Description} (${l.Status || "no status"})`), lines: lines.length, ...(await totals(page)) };
    if (!(await box.isEditable())) fail("Parts Entry Complete is locked for this login.");
    await box.click({ timeout: 10_000 });
    await idle(page);
    await save(page);
    return { open: [], lines: lines.length, ...(await totals(page)) };
  },

  // Service manager login: why the Tata campaign was not done. The reason always comes from staff.
  async campaign({ page }, { reg, sr, reason, done }) {
    await closeDialogs(page);
    await findSr(page, reg);
    await page.locator("tr.jqgrow a:visible", { hasText: exact(need(sr, "The service request")) }).first().click({ timeout: 15_000 });
    await idle(page, 60_000);
    await tab(page, "Applicable Campaign");
    const cells = () => rowsOf(page, "TM_SR_Campaign_Status", ["TM_SR_Campaign_Reason", "TM_SR_Campaign_Status"]);
    const want = done === true ? "Done" : "Not Completed";
    const why = done === true ? null : need(reason, "The reason", 80);
    // A car may have several campaigns; each has its own list of reasons below it.
    const list = page.locator("tr.jqgrow:visible").filter({ has: page.locator('td[id$="_l_TM_Campaign_Id"]') });
    const choose = async (n) => { await list.nth(n).locator('td[id$="_l_TM_Campaign_Name"]').click({ timeout: 15_000 }); await page.waitForTimeout(1500); await idle(page); };
    const count = await list.count();
    if (!count) fail("The DMS shows no campaign on this service request.");
    const ok = async () => (await cells()).some((r) => r.TM_SR_Campaign_Status === want);
    for (let n = 0; n < count; n++) {
      await choose(n);
      if (await ok()) continue;
      // An earlier answer is corrected in its own line, so that the DMS never holds two answers for one campaign.
      if (!(await cells()).length) { await press(page, "Service Campaign Reason:New"); await page.waitForTimeout(1500); }
      const row = await pinned(page, page.locator("tr.jqgrow:visible").filter({ has: page.locator('td[id$="_l_TM_SR_Campaign_Status"]') }));
      if (why) { await cellWrite(page, row, "TM_SR_Campaign_Reason", why); await page.waitForTimeout(1200); }
      await cellWrite(page, row, "TM_SR_Campaign_Status", want);
      await page.waitForTimeout(1200);
      await save(page);
    }
    // Seen again from the DMS, not from what was typed.
    await page.reload({ waitUntil: "domcontentloaded" });
    await idle(page, 60_000);
    await tab(page, "Applicable Campaign");
    const saved = [];
    for (let n = 0; n < count; n++) { await choose(n); if (!(await ok())) fail(`The DMS did not keep the status of campaign ${n + 1} of ${count}.`); saved.push(...(await cells())); }
    return { campaign: saved };
  },

  // An added labour line waits for an approval. The comment says who gave it; that always comes from staff.
  async approve_line({ page }, { jc, code, comment }) {
    await jobEntry(page, false);
    await mustBe(page, jc);
    // The code can be on two lines (insurance and customer share): only the lines the DMS asks about are answered.
    const asked = jobRow(page, need(code, "The labour code", 12)).filter({ has: page.locator('td[id$="_l_TM_Additional_JC_Status"][title="Requested"]') });
    const n = await asked.count();
    if (!n) fail("No labour line waits for an approval.");
    for (let i = 0; i < n && (await asked.count()); i++) {
      const row = await pinned(page, asked);
      await selectRow(page, row);
      await cellWrite(page, row, "TM_Additional_JC_Comment", need(comment, "Who approved it"));
      await cellWrite(page, row, "TM_Additional_JC_Status", "Approved");
      await save(page);
    }
    const mine = (await jobs(page)).filter((x) => x.TM_Job_Code_Picked === code);
    const j = mine.find((x) => x.TM_Additional_JC_Status === "Approved");
    if (!j || mine.some((x) => x.TM_Additional_JC_Status === "Requested")) fail("The DMS did not keep the approval.");
    await jobEntry(page, true);
    return { job: j };
  },

  // Tries to close the card. Not closed = the DMS says why, and nothing stays changed.
  async close({ page }, { jc, total }) {
    await tab(page, "Performed Jobs");
    await mustBe(page, jc);
    const t = await totals(page);
    if (t.status === "Closed") return { closed: true, ...t };
    if (!t.job_entry || !t.parts_entry) fail("Job entry or parts entry is not complete.");
    if (t.total == null || Math.abs(t.total - Number(total)) > 0.5) fail(`The total in the DMS is ${t.total}, not ${total}. Nothing was closed.`);
    const f = field(page, "Status");
    await f.click({ timeout: 10_000 });
    await f.fill("Closed");
    await page.keyboard.press("Tab");
    await page.waitForTimeout(1000);
    await idle(page, 60_000);
    if ((await read(page, "Status")) !== "Closed") { await undo(page); return { closed: false }; }
    await save(page);
    const after = await totals(page);
    if (after.status !== "Closed") await undo(page);
    return { closed: after.status === "Closed", ...after };
  },

  // Cannot be taken back here. Every value is proven first; an existing live invoice is returned instead of a second one.
  async invoice({ page }, { jc, account, contact, gstin, payment, total }) {
    await tab(page, "Job Card Invoice");
    await mustBe(page, jc);
    const before = live(await invoices(page));
    if (before.length) return { existing: true, invoices: numbered(before) };
    const t = await totals(page);
    if (t.status !== "Closed") fail("The job card is not closed.");
    if (t.total == null || Math.abs(t.total - Number(total)) > 0.5) fail(`The total in the DMS is ${t.total}, not ${total}. No invoice was made.`);
    await press(page, "Job Card Details:Validate Go Green Certificate").catch(() => {});
    await tab(page, "More Info");
    const b = await billTo(page);
    // Cash: the customer's own name, with whatever customer group the DMS keeps in Account, and no GSTIN.
    if (contact ? b.contact !== contact || (b.account || "") !== (account || "") || b.gstin : !account || b.account !== account || b.gstin !== gstin) fail("The bill-to name or GSTIN is not as expected. No invoice was made.");
    if (b.payment !== payment) fail(`The payment type is ${b.payment}, not ${payment}. No invoice was made.`);
    await tab(page, "Job Card Invoice");
    await mustBe(page, jc);
    await press(page, "Invoices:Consolidated Invoice", 120_000);
    for (let i = 0; i < 20; i++) { const made = live(await invoices(page)); if (numbered(made).length) return { existing: false, invoices: numbered(made) }; await page.waitForTimeout(1500); }
    return { existing: false, invoices: [] };
  },

  async irn({ page }, args) {
    const facts = () => invoiceFacts(page);
    let f = await openInvoice(page, args);
    if (f.irn) return { existing: true, ...f };
    await press(page, "Invoices:Generate IRN", 120_000);
    for (let i = 0; i < 30 && !(f = await facts()).irn; i++) await page.waitForTimeout(1500);
    return { existing: false, ...f };
  },

  // Opens the invoice and reads it. Asks for no IRN (a customer without GSTIN gets none).
  async open_invoice({ page }, args) { return openInvoice(page, args); },

  // A cash bill has no IRN. The DMS prints it only after its QR code is made (an empty page before that).
  async qr_code({ page }, { number }) {
    const no = need(number, "The invoice number", 40);
    if ((await read(page, "Invoice No.")) !== no) fail("Another invoice is open.");
    await tab(page, "Invoice List");
    await page.locator("tr.jqgrow a:visible", { hasText: exact(no) }).first().click({ timeout: 15_000 });
    await idle(page, 60_000);
    if ((await read(page, "Invoice No.")) !== no) fail("Another invoice is open.");
    const b = page.locator('button[aria-label="Consolidated Invoice:Generate QR Code"]:visible').first();
    if (!(await b.count()) || (await b.isDisabled())) return { made: false };
    await b.click({ timeout: 15_000 });
    await page.waitForTimeout(4000);
    await idle(page, 90_000);
    return { made: true };
  },

  // The printed invoice. The report window opens once per sign-in.
  async pdf(s, { number }) {
    const { page } = s;
    if ((await read(page, "Invoice No.")) !== need(number, "The invoice number", 40)) fail("Another invoice is open.");
    await page.locator('#tb_11, [title="Report(s)"]').first().click({ timeout: 8000 });
    const pick = page.locator("select:visible").filter({ hasText: "Consolidated Invoice(e)" }).first();
    await pick.waitFor({ timeout: 25_000 });
    await pick.selectOption({ label: "Consolidated Invoice(e)" });
    await idle(page);
    s.keepDownload = true;
    s.download = null;
    try {
      await page.locator('button:visible:has-text("Submit")').first().click({ timeout: 15_000 });
      for (let i = 0; i < 100 && !s.download; i++) await page.waitForTimeout(1000);
    } finally { s.keepDownload = false; }
    const bytes = s.download;
    s.download = null;
    if (!bytes) fail("The DMS did not give the invoice PDF.");
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-" || bytes.length > 5_000_000) fail("The file from the DMS is not a PDF invoice.");
    if (bytes.length < 4000) fail("The invoice PDF from the DMS is an empty page.");
    return { pdf: bytes.toString("base64") };
  },

  // The actions of a learned rule, in order.
  async apply({ page }, { jc, actions }) {
    if (!Array.isArray(actions) || !actions.length || actions.length > 8) fail("A rule has 1 to 8 actions.");
    for (const a of actions) { const bad = checkRuleAction(a); if (bad) fail(bad); }
    await mustBe(page, jc);
    const done = [];
    for (const a of actions) {
      if (a.op === "open_tab") await tab(page, a.tab);
      else if (a.op === "set_field") { await tab(page, a.tab); await mustBe(page, jc); if (await write(page, squash(a.label), squash(a.value))) await save(page); }
      else if (a.op === "click") { if (!(await page.locator(`button[aria-label="${quote(a.button)}"]:visible`).count())) await tab(page, "Performed Jobs"); await press(page, a.button, 90_000); }
      else if (a.op === "save") await save(page);
      else if (a.op === "reload") { await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 }); await idle(page, 60_000); }
      else if (a.op === "wait") await page.waitForTimeout(Number(a.seconds) * 1000);
      done.push(a.op);
    }
    return { done };
  },

  // Names of fields and buttons on a tab, for writing a rule. Names and phone numbers of customers are left out.
  async look({ page }, { tab: name }) {
    if (name) { if (!RULE_TABS.includes(name)) fail(`Unknown tab. Use one of: ${RULE_TABS.join(", ")}.`); await tab(page, name); }
    return page.evaluate(() => {
      const hide = /contact|phone|customer|account|address|name|email|chassis/i;
      const seen = (e) => e.getBoundingClientRect().height > 1;
      return {
        title: document.title,
        fields: [...document.querySelectorAll("input[aria-label],textarea[aria-label]")].filter(seen).map((e) => { const l = e.getAttribute("aria-label"); return `${l} = ${hide.test(l) ? (e.value ? "(filled)" : "(empty)") : e.type === "checkbox" ? e.checked : e.value.slice(0, 80) || "(empty)"}${e.readOnly || e.disabled ? " [locked]" : ""}`; }).slice(0, 150),
        buttons: [...document.querySelectorAll("button[aria-label]")].filter((b) => seen(b) && !b.disabled).map((b) => b.getAttribute("aria-label")).slice(0, 60),
        tabs: [...document.querySelectorAll("[role=tab]")].filter(seen).map((t) => t.innerText.trim()).filter(Boolean).slice(-14),
      };
    });
  },
};

// Screens that do not fit are in a drop-down that ignores scripts, so the window is made wide for the click.
async function openScreen(page, name) {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 5200, height: size.height });
  await idle(page);
  try { await page.locator("#s_sctrl_tabScreen li[role=tab]:visible, #s_sctrl_tabScreen a:visible", { hasText: exact(name) }).first().click({ timeout: 15_000 }); await idle(page, 60_000); } finally { await page.setViewportSize(size); }
}

export const INVOICE_STEPS = Object.keys(OPS);
// One step on the open page of session s: { step, ... } -> { messages, ...what the step returns }
export async function invoiceStep(s, page, body = {}) {
  const run = Object.hasOwn(OPS, String(body.step)) ? OPS[body.step] : fail("Unknown step.");
  await idle(page, 60_000);
  s.page = page;
  const r = await messages(s, () => run(s, body)).catch((err) => {
    // A time-out says which element it waited for, else nobody can tell what is different on the page.
    const on = /waiting for (.+)/.exec(String(err.message));
    if (/timeout/i.test(err.message) && on) err.message = `${String(err.message).split("\n")[0]} (step ${body.step}, waiting for ${on[1].replace(/\x1b\[\d+m/g, "").slice(0, 160)})`;
    throw err;
  });
  return { ...r.value, messages: r.messages };
}
