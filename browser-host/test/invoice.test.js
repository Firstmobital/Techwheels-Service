// The invoice steps (DBL-0373) against a stand-in job card: guards, messages and what a learned rule may touch.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkRuleAction, invoiceStep, rupees } from "../src/invoice.js";

const JC = "JC-MbtPlt-JP2-2627-093101";
const input = (label, value, extra = "") => `<label>${label}<input aria-label="${label}" value="${value}" ${extra}></label>`;
const card = (o = {}) => `<title>Card</title><body><script>var pressed=[];</script>
${["Performed Jobs", "Job Card Invoice", "More Info"].map((t) => `<li role="tab">${t}</li>`).join("")}
${input("Job Card  #", o.jc || JC)}${input("Status", o.status || "Open", `onchange="if('${o.refuse || ""}'&&this.value==='Closed'){alert('${o.refuse || ""}');this.value='Open'}"`)}
${input("Final Labour Amt", "Rs.23,600.00")}${input("Final Parts Amt", "Rs.23,230.00")}${input("Final Amt", "Rs.46,830.00")}
<input type="checkbox" aria-label="Job Entry Complete?" checked><input type="checkbox" aria-label="Parts Entry Complete?" checked>
${input("Account", o.account || "X C/O Y")}${input("Contact Full Name", "")}${input("Payment Type", "CREDIT")}${input("GSTIN", "08AABCL5045N1Z8")}${input("Dealer Comments", "")}
<button aria-label="Job Card Details:Validate Go Green Certificate">v</button>
<button aria-label="Invoices:Consolidated Invoice" onclick="pressed.push('invoice');document.querySelector('tbody').innerHTML='<tr class=jqgrow><td id=1_s_1_l_Invoice_Number title=EMBTAI2627099931>E</td><td id=1_s_1_l_Status title=New>New</td></tr>'">i</button>
<table><tbody>${o.row || ""}</tbody></table></body>`;

let browser, page;
const s = { dialogs: [] };
before(async () => {
  browser = await chromium.launch(); page = await browser.newPage();
  page.on("dialog", async (d) => { s.dialogs.push({ message: d.message() }); await d.dismiss(); });
});
after(async () => { await browser.close(); });
const show = async (o) => { s.dialogs = []; await page.goto("about:blank"); await page.setContent(card(o)); };
const go = (body) => invoiceStep(s, page, body);
const pressed = () => page.evaluate(() => pressed);
const BILL = { step: "invoice", jc: JC, account: "X C/O Y", gstin: "08AABCL5045N1Z8", payment: "CREDIT", total: 46830 };

test("close: a refusal comes back as the message of the DMS", async () => {
  await show({ refuse: "Dealer comment should not be blank.(SBL-EXL-00151)" });
  assert.deepEqual(await go({ step: "close", jc: JC, total: 46830 }), { closed: false, messages: ["Dealer comment should not be blank.(SBL-EXL-00151)"] });
  await show();
  assert.equal((await go({ step: "close", jc: JC, total: 46830 })).closed, true);
  await show();
  await assert.rejects(go({ step: "close", jc: JC, total: 50000 }), /Nothing was closed/);
  await assert.rejects(go({ step: "close", jc: "JC-MbtPlt-JP2-2627-000001", total: 46830 }), /Another job card is open/);
});

test("invoice: made once, only when closed and everything is as expected", async () => {
  for (const [o, b, re] of [[{}, {}, /not closed/], [{ status: "Closed" }, { total: 1 }, /No invoice was made/], [{ status: "Closed", account: "Z C/O Y" }, {}, /bill-to/], [{ status: "Closed" }, { payment: "CASH" }, /payment type/]]) {
    await show(o);
    await assert.rejects(go({ ...BILL, ...b }), re);
    assert.deepEqual(await pressed(), []);
  }
  await show({ status: "Closed" });
  const r = await go(BILL);
  assert.equal(r.existing, false);
  assert.equal(r.invoices[0].Invoice_Number, "EMBTAI2627099931");
  assert.equal((await go(BILL)).existing, true);
  assert.deepEqual(await pressed(), ["invoice"]);
  // an unfinished row: nothing is pressed either
  await show({ status: "Closed", row: '<tr class="jqgrow"><td id="1_s_1_l_Invoice_Number" title="7-100000000001">7</td><td id="1_s_1_l_Status" title="Created">C</td></tr>' });
  assert.deepEqual((({ existing, invoices }) => ({ existing, invoices }))(await go(BILL)), { existing: true, invoices: [] });
  assert.deepEqual(await pressed(), []);
});

test("a rule fills a harmless field on the right card, and nothing else", async () => {
  await show();
  await go({ step: "apply", jc: JC, actions: [{ op: "set_field", tab: "Performed Jobs", label: "Dealer Comments", value: "Accident repair" }] });
  assert.equal(await page.inputValue('[aria-label="Dealer Comments"]'), "Accident repair");
  await assert.rejects(go({ step: "apply", jc: JC, actions: [{ op: "set_field", tab: "More Info", label: "GSTIN", value: "x" }] }), /may not be changed/);
  for (const label of ["Account", "Contact Full Name", "Payment Type", "PAN", "Final Labour Amt", "Discount %", "Status", "Insurance Co", "Job Entry Complete?", "Customer Approval Status", "Chassis No"]) assert.ok(checkRuleAction({ op: "set_field", tab: "More Info", label, value: "x" }), label);
  for (const button of ["Invoices:Consolidated Invoice", "Invoices:Generate IRN", "Invoices:Cancel IRN", "Performed Jobs:New", "Line Items:Delete"]) assert.ok(checkRuleAction({ op: "click", button }), button);
  for (const a of [{ op: "click", button: "Job Card Details:Fetch Campaign" }, { op: "save" }, { op: "wait", seconds: 5 }, { op: "set_field", tab: "Performed Jobs", label: "Service Exempt Reason", value: "Accident Repair" }, { op: "set_field", tab: "Performed Jobs", label: "Delay Reason", value: "x" }]) assert.equal(checkRuleAction(a), null, JSON.stringify(a));
  assert.match(checkRuleAction({ op: "eval" }), /Unknown action/);
  await assert.rejects(go({ step: "constructor" }), /Unknown step/);
});

test("rupees", () => { assert.equal(rupees("Rs.1,24,015.00"), 124015); assert.equal(rupees(""), null); assert.equal(rupees("Rs.0.00"), 0); });
