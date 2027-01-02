// The structured view of a Siebel page (lists.js), on a page built like the real workshop DMS: headers and rows in separate
// tables, empty cells titled with their own id, an old row selected by itself, and a second page.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { pageLists } from "../src/lists.js";
import { siebelStep } from "../src/siebel.js";

const COLS = ["SR_Number", "Service_Type", "Serial_Number", "TM_Mode"]; const LABELS = ["SR #", "Service Type", "Chassis No./ Registration No.", "Mode"];
const html = `<title>x</title><style>.ui-state-disabled{opacity:.3}</style><body><script>
var clicks=[], at=0, sel="SR-MbtPlt/JP1-2425-000001";
var P=[[["SR-MbtPlt/JP1-2425-000001","Paid Service"],["SR-MbtPlt/JP1-2425-000002","Accident"]],[["SR-MbtPlt/JP1-2627-000009","Accident"]]];
var JC={"SR-MbtPlt/JP1-2425-000001":"JC-MbtPlt-JP1-2425-000111"};
function draw(){document.title="Service Request Field Service Details: "+sel;
 b.innerHTML=P[at].map(function(r,i){var n=i+1,c=function(k,v,h){return '<td role="gridcell" id="'+n+'_s_3_l_'+k+'" title="'+(v||n+"_s_3_l_"+k)+'">'+(h||v||"&nbsp;")+'</td>'};
  return '<tr class="jqgrow'+(r[0]===sel?' ui-state-highlight':'')+'" aria-selected="'+(r[0]===sel)+'" onclick="if(event.target.tagName!==\\'A\\'){sel=\\''+r[0]+'\\';clicks.push(\\'row\\')}else clicks.push(\\'link\\');setTimeout(draw,50)">'+c("SR_Number",r[0],'<a href="#">'+r[0]+'</a>')+c("Service_Type",r[1])+c("Serial_Number","MAT1")+c("TM_Mode","")+'</tr>'}).join("");
 cnt.innerText=at?"3 - 3 of 3":"1 - 2 of 2+"; next_pager_3.className=at?"ui-state-disabled":""; prev_pager_3.className=at?"":"ui-state-disabled";
 jb.innerHTML=JC[sel]?'<tr class="jqgrow"><td id="1_s_1_l_Order_Number" title="'+JC[sel]+'">'+JC[sel]+'</td></tr>':"";}
</script>
<div class="siebui-applet" title="Search"><input aria-label="Registration No."><button aria-label="Search:Go">Go</button></div>
<div class="siebui-applet" title="Any Title"><button aria-label="Service Requests:New" onclick="clicks.push('NEW')">New</button><span class="siebui-row-counter" id="cnt"></span>
<table><tr>${COLS.map((c, i) => `<th role="columnheader" id="s_3_l_${c}">${LABELS[i]}</th>`).join("")}<th role="columnheader" id="s_3_l_Hidden" style="display:none">Hidden</th></tr></table>
<table><tbody id="b"></tbody></table><span id="prev_pager_3">&lt;</span><span id="next_pager_3" onclick="at=1;sel=P[1][0][0];clicks.push('next');draw()">&gt;</span></div>
<div class="siebui-applet" title="Jobs"><button aria-label="Job Card:New Job Card" onclick="clicks.push('NEWJC')">New Job Card</button><table><tr><th role="columnheader" id="s_1_l_Order_Number">Job Card #</th></tr></table><table><tbody id="jb"></tbody></table></div>
<script>draw()</script></body>`;
let browser, page;
before(async () => { browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE }); page = await browser.newPage(); });
after(() => browser?.close());
const show = () => page.setContent(html);

test("rows, the selected row, the counter, more pages and empty cells come from the page itself", async () => {
  await show();
  const [sr, jc, ...rest] = await page.evaluate(pageLists);
  assert.equal(rest.length, 0);
  assert.deepEqual([sr.name, sr.counter, sr.more, sr.before, sr.rows.length], ["Service Requests", "1 - 2 of 2+", true, false, 2]);
  assert.deepEqual(sr.labels, Object.fromEntries(COLS.map((c, i) => [c, LABELS[i]])));
  assert.deepEqual(sr.rows[0], { selected: true, cells: { SR_Number: "SR-MbtPlt/JP1-2425-000001", Service_Type: "Paid Service", Serial_Number: "MAT1", TM_Mode: "" } });
  assert.equal(sr.rows[1].selected, false);
  assert.deepEqual([jc.name, jc.rows[0].cells.Order_Number], ["Job Card", "JC-MbtPlt-JP1-2425-000111"]);
});
test("another row is selected without pressing its link or any button, and the lists under it follow", async () => {
  await show();
  const r = await siebelStep(page, { step: "select", name: "Service Requests", value: "SR-MbtPlt/JP1-2425-000002", all: true });
  assert.match(r.view, /000002$/);
  assert.deepEqual([r.all[0].rows[1].selected, r.all[1].rows.length], [true, 0]);
  assert.deepEqual(await page.evaluate(() => clicks), ["row"]);
  await assert.rejects(siebelStep(page, { step: "select", name: "Service Requests", value: "SR-X" }), /not found/);
  await assert.rejects(siebelStep(page, { step: "select", name: 'x"] *', value: "SR-X" }), /not found/);
});
test("the next page of a named list; without all nothing more is returned", async () => {
  await show();
  const r = await siebelStep(page, { step: "next", name: "Service Requests", all: true });
  assert.deepEqual([r.all[0].rows.length, r.all[0].more, r.all[0].before], [1, false, true]);
  await assert.rejects(siebelStep(page, { step: "next", name: "Service Requests" }), /no next page/);
  assert.equal("all" in await siebelStep(page, { step: "read" }), false);
  assert.deepEqual(await page.evaluate(() => clicks), ["next"]);
});
