// The read-only steps for Siebel lists (DBL-0330) against a stand-in page: only a search may type or press,
// and only the asked columns leave the page.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { siebelStep } from "../src/siebel.js";

const applet = (title, body, extra = "") => `<div class="siebui-applet" title="${title}">${extra}${body}</div>`;
const page1 = (o = {}) => `<title>List</title><body><script>
var pressed=[], mode="", at=1;
const DATA=[["P1","ONE","A Customer"],["P2","TWO","B Customer"]];
function cell(r,c,v,edit){return '<td id="'+r+'_s_1_l_'+c+'" onclick="pressed.push(\\'row'+r+'\\')">'+(edit?'<input value="${o.dirty ? "old" : ""}">':v)+'</td>'}
function draw(){const q=mode==="q";document.getElementById("b").innerHTML=(q?[["","",""]].concat(${o.rows2 ? "DATA" : "[]"}):DATA).map((d,i)=>'<tr class="jqgrow">'+cell(i+1,"Part",d[0],q)+cell(i+1,"Name",d[1],q)+cell(i+1,"Customer",d[2])+'</tr>').join("");
document.getElementById("go").style.display=document.getElementById("cancel").style.display=q&&!${!!o.noGo}?"":"none";}
</script>
${applet(" Prices", `<button aria-label="Query" onclick="pressed.push('Query');mode='q';draw()">Q</button><button id="go" aria-label="Go" onclick="pressed.push('Go:'+[...document.querySelectorAll('td input')].map(x=>x.value).join('|'));mode='';draw()">G</button><button id="cancel" aria-label="Cancel">C</button><button aria-label="New" onclick="pressed.push('New')">N</button><button aria-label="Delete" onclick="pressed.push('Delete')">D</button>
<table><tr><th role="columnheader" id="s_1_l_Part">Part</th><th role="columnheader" id="s_1_l_Name">Name</th><th role="columnheader" id="s_1_l_Customer">Customer</th></tr><tbody id="b"></tbody></table><span id="next_pager_1" onclick="pressed.push('next');this.className='ui-state-disabled'">&gt;</span>`)}
${applet("Search", `<input aria-label="Registration No." value="left"><input aria-label="Status"><button aria-label="Search:Go" onclick="pressed.push('Search:'+[...this.parentNode.querySelectorAll('input')].map(x=>x.value).join('|'))">Go</button>${o.addButton ? '<button aria-label="Search:x">x</button><button aria-label="Create:Go">Create</button>' : ""}`)}
${applet("Add", `<input aria-label="Registration No."><button aria-label="Add:Go" onclick="pressed.push('ADD')">Add &amp; Go</button>`)}
<script>draw()</script></body>`;

let browser, page;
before(async () => { browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE }); page = await browser.newPage(); });
after(async () => { await browser.close(); });
const show = async (o) => { await page.goto("about:blank"); await page.setContent(page1(o)); };
const pressed = () => page.evaluate(() => pressed);
const read = [{ list: "Prices", columns: ["Part", "Name"] }];

test("reads only the asked columns", async () => {
  await show();
  const r = await siebelStep(page, { step: "read", read: [...read, { list: "Nothing", columns: ["Part"] }] });
  assert.deepEqual(r.lists[0], { list: "Prices", found: true, missing: [], rows: [{ Part: "P1", Name: "ONE" }, { Part: "P2", Name: "TWO" }], more: true });
  assert.equal(r.lists[1].found, false);
  assert.doesNotMatch(JSON.stringify(r), /Customer/);
  assert.deepEqual((await siebelStep(page, { step: "read", read: [{ list: "Prices", columns: ["Rate"] }] })).lists[0].missing, ["Rate"]);
});

test("a query types only in search mode and presses only Query and Go", async () => {
  await show();
  await siebelStep(page, { step: "query", list: "Prices", fields: { Part: "P1", Name: "*O*" }, read });
  assert.deepEqual((await pressed()).filter((x) => !x.startsWith("row")), ["Query", "Go:P1|*O*"]);
});

test("a page that is not in search mode is never typed into", async () => {
  for (const o of [{ noGo: true }, { rows2: true }, { dirty: true }]) {
    await show(o);
    await assert.rejects(siebelStep(page, { step: "query", list: "Prices", fields: { Part: "P1" } }), /Nothing was typed/, JSON.stringify(o));
    assert.ok(!(await pressed()).some((x) => x.startsWith("Go")));
    assert.ok(!(await page.locator("td input").evaluateAll((i) => i.some((x) => x.value === "P1"))));
  }
});

test("the search form is filled whole; the form that creates records is never used", async () => {
  await show();
  await siebelStep(page, { step: "search", fields: { Status: "Closed" } });
  assert.deepEqual(await pressed(), ["Search:|Closed"]); // the value left from an earlier search is gone
  assert.equal(await page.locator('[title="Add"] input').inputValue(), "");
  await show();
  await assert.rejects(siebelStep(page, { step: "search", fields: { "Chassis No": "X" } }), /was not found/);
  await assert.rejects(siebelStep(page, { step: "search", fields: {} }), /Say what/);
  assert.deepEqual(await pressed(), []);
  await show({ addButton: true });
  await assert.rejects(siebelStep(page, { step: "search", fields: { Status: "Closed" } }), /looks different/);
  assert.deepEqual(await pressed(), []);
});

test("rows, pages, and nothing else", async () => {
  await show();
  await siebelStep(page, { step: "row", list: "Prices", index: 1, column: "Name" });
  await siebelStep(page, { step: "next", list: "Prices" });
  assert.deepEqual(await pressed(), ["row2", "next"]);
  await assert.rejects(siebelStep(page, { step: "next", list: "Prices" }), /no next page/);
  for (const step of ["click", "save", "constructor", undefined]) await assert.rejects(siebelStep(page, { step }), /Unknown step/);
  await assert.rejects(siebelStep(page, { step: "read", read: [{ list: "Prices", columns: ['x"]'] }] }), /Unknown column/);
});

test("right after the sign-in the screen tabs are waited for", async () => {
  await page.goto("about:blank");
  await page.setContent(`<div id="s_sctrl_tabScreen"></div><script>var at="";setTimeout(()=>{s_sctrl_tabScreen.innerHTML='<li role="tab" onclick="at=1">Service Request</li>'},1500)</script>`);
  await siebelStep(page, { step: "screen", name: "Service Request" });
  assert.equal(await page.evaluate(() => at), 1);
});
