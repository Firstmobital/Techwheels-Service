// The labour code twice on one job card: one line gets the whole amount, the other is not required.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { invoiceStep } from "../src/invoice.js";

const JC = "JC-MbtPlt-JP2-2627-093101";
const COLS = ["TM_Job_Code_Picked", "TM_Billing_Type", "Status", "TM_Extra_Charge", "TM_Depreciation_Percent", "TM_Remarks"];
const row = (n, v) => `<tr class="jqgrow" id="${n}">${COLS.map((c, i) => `<td id="${n}_s_1_l_${c}" title="${v[i]}">${v[i]}</td>`).join("")}</tr>`;
const card = (rows) => `<title>Card</title><body><li role="tab">Performed Jobs</li><input aria-label="Job Card  #" value="${JC}"><input aria-label="Status" value="Open">
<input aria-label="Final Labour Amt" value="0"><input aria-label="Final Parts Amt" value="0"><input aria-label="Final Amt" value="0"><input type="checkbox" aria-label="Job Entry Complete?" checked><input type="checkbox" aria-label="Parts Entry Complete?" checked>
<button aria-label="Performed Jobs:Calculate Price-All Jobs">c</button><table id="s_1_l"><tbody>${rows.map((r, i) => row(i + 1, r)).join("")}</tbody></table>
<script>document.querySelectorAll('td').forEach(td=>td.addEventListener('click',()=>{if(td.querySelector('input'))return;const i=document.createElement('input');i.value=td.title;td.textContent='';td.append(i);i.focus();i.addEventListener('blur',()=>{td.title=i.value;td.textContent=i.value})}))</script></body>`;
let browser, page;
before(async () => { browser = await chromium.launch(); page = await browser.newPage(); });
after(async () => { await browser.close(); });

test("one line is kept, the twin and other codes are cancelled", async () => {
  for (const rows of [
    [["980016", "INSURANCE", "Done", "Rs.500.00", "100", "x"], ["980016", "PAID", "New", "Rs.700.00", "0", "y"], ["111111", "PAID", "New", "Rs.9.00", "0", "z"]],
  ]) {
    await page.goto("about:blank"); await page.setContent(card(rows));
    const r = await invoiceStep({ dialogs: [] }, page, { step: "labour", jc: JC, code: "980016", amount: 20000, billing: "INSURANCE" });
    const on = r.jobs.filter((j) => !/^cancel/i.test(j.Status));
    assert.equal(on.length, 1, JSON.stringify(r.jobs));
    assert.deepEqual([on[0].TM_Job_Code_Picked, on[0].TM_Billing_Type, on[0].Status, on[0].TM_Extra_Charge, on[0].TM_Depreciation_Percent], ["980016", "INSURANCE", "Done", "20000", "100"]);
  }
});

test("a line staff keeps is not touched; a cancelled line is used again under its own name", async () => {
  await page.goto("about:blank");
  await page.setContent(card([["OTFIT", "PAID", "Cancelled-NotRequired", "Rs.0.00", "0", "SILL PANEL"], ["980016", "PAID", "Done", "Rs.550.00", "0", "WHEEL ALIGNMENT"], ["980016", "PAID", "New", "Rs.70.00", "0", "OLD"]]));
  const r = await invoiceStep({ dialogs: [] }, page, { step: "labour", jc: JC, code: "OTFIT", amount: 18000, billing: "INSURANCE", keep: [{ code: "980016", remarks: "WHEEL ALIGNMENT" }] });
  assert.deepEqual(r.jobs.map((j) => [j.TM_Job_Code_Picked, j.TM_Billing_Type, /^cancel/i.test(j.Status), j.TM_Extra_Charge, j.TM_Remarks]), [
    ["OTFIT", "INSURANCE", false, "18000", "ACCIDENTAL LABOUR"], ["980016", "PAID", false, "Rs.550.00", "WHEEL ALIGNMENT"], ["980016", "PAID", true, "Rs.70.00", "OLD"]]);
});

test("one bill, two payers: the insurer's line and the customer's own PAID line", async () => {
  await page.goto("about:blank");
  await page.setContent(card([["980016", "INSURANCE", "Done", "Rs.13000.00", "100", "x"], ["980016", "PAID", "New", "Rs.0.00", "0", "CUSTOMER SHARE LABOUR"]]));
  const r = await invoiceStep({ dialogs: [] }, page, { step: "labour", jc: JC, code: "980016", amount: 9000, billing: "INSURANCE", customer: 4000 });
  assert.deepEqual(r.jobs.map((j) => [j.TM_Billing_Type, j.Status, j.TM_Extra_Charge]), [["INSURANCE", "Done", "9000"], ["PAID", "Done", "4000"]]);
});
