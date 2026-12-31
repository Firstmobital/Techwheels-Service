// "Parts Entry Complete?" is ticked only when every part line, on every page of the grid, is issued or cancelled.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { invoiceStep } from "../src/invoice.js";

const JC = "JC-MbtPlt-JP2-2627-093101";
const card = (statuses) => `<title>Card</title><body><li role="tab">Order List</li><li role="tab">Job Card Parts</li>
<table><tr><td id="1_s_9_l_Order_Number"><input></td></tr></table>
${["Job Card  #:" + JC, "Status:Open", "Final Labour Amt:Rs.0.00", "Final Parts Amt:Rs.500.00", "Final Amt:Rs.500.00"].map((x) => { const [l, v] = x.split(":"); return `<input aria-label="${l}" value="${v}">`; }).join("")}
<input type="checkbox" aria-label="Job Entry Complete?"><input type="checkbox" aria-label="Parts Entry Complete?">
<button aria-label="Line Items:Validate">v</button><button aria-label="Line Items:Get Price All">p</button>
<span id="s_1_rc"></span><table id="s_1_l"><tbody></tbody></table><div id="first_pager_s_1_l"><span onclick="at=0;draw()">|&lt;</span></div><div id="next_pager_s_1_l"><span onclick="at=Math.min(at+2,all.length-2);draw()">&gt;</span></div>
<script>var all=${JSON.stringify(statuses)},at=0;function draw(){document.querySelector('#s_1_rc').innerText=(at+1)+' - '+Math.min(at+2,all.length)+' of '+all.length;
document.querySelector('#s_1_l tbody').innerHTML=all.slice(at,at+2).map((s,i)=>'<tr class="jqgrow"><td id="'+i+'_s_1_l_Line_Number" title="'+(at+i+1)+'">'+(at+i+1)+'</td><td id="'+i+'_s_1_l_TM_Part_Description" title="PART '+(at+i+1)+'">P</td><td id="'+i+'_s_1_l_Status" title="'+s+'">'+s+'</td></tr>').join('')}draw()</script></body>`;
let browser, page;
before(async () => { browser = await chromium.launch(); page = await browser.newPage(); });
after(async () => { await browser.close(); });
const run = async (statuses) => { await page.goto("about:blank"); await page.setContent(card(statuses)); return invoiceStep({ dialogs: [] }, page, { step: "parts_done", jc: JC }); };

test("all issued or cancelled: ticked", async () => {
  const r = await run(["Cancelled", "Shipped", "Shipped", "Cancelled", "Shipped"]);
  assert.deepEqual([r.open, r.lines, r.parts_entry], [[], 5, true]);
});
test("one open part on the last page: named and not ticked", async () => {
  const r = await run(["Cancelled", "Shipped", "Shipped", "Cancelled", "Open"]);
  assert.deepEqual([r.open, r.parts_entry], [["PART 5 (Open)"], false]);
});
