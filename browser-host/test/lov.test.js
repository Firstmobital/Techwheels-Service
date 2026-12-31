// Pick lists of a Siebel list row: the box is replaced by text on Tab, and typing alone finds nothing.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { lovPick } from "../src/lov.js";

const html = (o = {}) => `<style>ul{list-style:none}</style><table><tr class="jqgrow"><td id="1_s_1_l_Service_Type">&nbsp;</td><td id="1_s_1_l_KM">1</td></tr></table>
<ul id="m" class="ui-autocomplete ui-menu" style="display:none"></ul><script>
const ALL=${JSON.stringify(o.all || ["Accident", "Accident Repeat", "Running Repairs"])}, cell=document.getElementById("1_s_1_l_Service_Type"); let picked="";
function show(list){m.innerHTML=(list.length?list:["No search results."]).map(x=>'<li class="ui-menu-item"><div>'+x+'</div></li>').join("");m.style.display="block";
 m.querySelectorAll("li").forEach(l=>l.onclick=()=>{const v=l.innerText;m.style.display="none";if(ALL.includes(v)){picked=v;const i=cell.querySelector("input");if(i)i.value=v}})}
function edit(){if(cell.querySelector("input"))return;cell.innerHTML='<input id="1_Service_Type"><span class="siebui-icon-dropdown" style="display:inline-block;width:20px;height:20px">v</span>';
 const i=cell.querySelector("input");i.focus();i.oninput=()=>{picked="";if(i.value)setTimeout(()=>show(${o.typing ? "ALL.filter(x=>x.startsWith(i.value))" : "[]"}),300)};
 cell.querySelector("span").onclick=(e)=>{e.stopPropagation();setTimeout(()=>show(${o.noIcon ? "[]" : "ALL"}),600)};
 i.onkeydown=(e)=>{if(e.key==="Tab"){e.preventDefault();m.style.display="none";cell.textContent=${o.drops ? '""' : "picked"}}}}
cell.onclick=edit;</script>`;
let browser, page;
before(async () => { browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE }); page = await browser.newPage(); });
after(async () => { await browser.close(); });
const pick = async (o, value = "Accident", ref = "td") => {
  await page.goto("about:blank"); await page.setContent(html(o));
  if (ref === "input") await page.click("td");
  await page.evaluate((r) => document.querySelector(r).setAttribute("data-twref", "0-1"), ref);
  return lovPick(page, page.mainFrame(), "0-1", value);
};
const text = () => page.evaluate(() => cell.querySelector("input")?.value ?? cell.innerText.trim());

test("the exact choice is taken from the whole list, and read back after the box is gone", { timeout: 60_000 }, async () => {
  for (const ref of ["td", "input"]) { assert.deepEqual(await pick({}, "Accident", ref), { value: "Accident" }); assert.equal(await text(), "Accident"); }
});
test("when the icon shows nothing, typing narrows the list", { timeout: 60_000 }, async () => {
  assert.deepEqual(await pick({ noIcon: true, typing: true }), { value: "Accident" });
});
test("a value that is not offered is refused with the real choices, and nothing half-typed stays", { timeout: 90_000 }, async () => {
  await assert.rejects(pick({ all: ["Accident Repeat", "Running Repairs"] }), /not one of the choices. The list offers: Accident Repeat \| Running Repairs/);
  assert.equal(await text(), "");
});
test("a pick the field does not keep is never reported as done", { timeout: 90_000 }, async () => {
  await assert.rejects(pick({ drops: true }), /does not keep it/);
});
