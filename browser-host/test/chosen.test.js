// Forms that hide the real control: "Chosen" dropdowns (as on the TMIBASL claim
// form) and styled radio buttons. The hidden control must be listed and usable.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { BrowserPool } from "../src/pool.js";

const PAGE = `<title>claim</title><style>.off{display:none}.r{opacity:0;position:absolute}</style>
<div>Accident State* <select id="ACC_STATE" name="ACC_STATE" class="off"><option value="">--Select--</option><option value="8">RAJASTHAN</option><option value="9">GUJARAT</option></select>
<div class="chosen-container"><a class="chosen-single"><span>--Select--</span></a><input type="text"></div></div>
<div>Accident City* <select id="ACC_CITY" name="ACC_CITY" class="off"><option value="">Select</option></select>
<div class="chosen-container"><a class="chosen-single"><span>Select</span></a><input type="text"></div></div>
<select id="HIDDEN" name="HIDDEN" class="off"><option>secret</option></select>
<div>Third Party Loss* <input class="r" type="radio" id="y" name="TPL" value="1"><label for="y">Yes</label><input class="r" type="radio" id="n" name="TPL" value="0"><label for="n">No</label></div>
<label><input type="checkbox" id="FRONT">Front</label><input name="PLACE">
<script>
window.log=[];
ACC_STATE.addEventListener("change",()=>{log.push("state");setTimeout(()=>{ACC_CITY.innerHTML='<option value="">Select</option><option value="1">JAIPUR</option><option value="2">AJMER</option><option value="3">DUP</option><option value="4">DUP</option>'},700)});
ACC_STATE.addEventListener("chosen:updated",()=>{ACC_STATE.nextElementSibling.querySelector("span").textContent=ACC_STATE.selectedOptions[0].text});
document.querySelectorAll("[name=TPL]").forEach(e=>e.addEventListener("change",()=>log.push("tpl"+e.value)));
</script>`;
let site, base, dataDir, pool;
const id = "agent-c";
before(async () => {
  site = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(PAGE); });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${site.address().port}`;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "bhc-"));
  pool = new BrowserPool({ chromium, dataDir, executablePath: process.env.BROWSER_EXECUTABLE });
});
after(async () => { await pool.close(id); site.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

const open = async () => {
  await pool.act(id, "agent", { action: "goto", url: `${base}/`, allowedHosts: ["127.0.0.1"] });
  const els = (await pool.snapshot(id)).frames[0].elements;
  return { els, ref: (re) => /^\[([\d-]+)\]/.exec(els.find((l) => re.test(l)) || "")?.[1] };
};
const page = () => pool.sessions.get(id).page;

test("hidden dropdowns and radio buttons are listed with their choices", { timeout: 60_000 }, async () => {
  const { els } = await open();
  assert.ok(els.some((l) => /select "ACC_STATE" value="--Select--" choices: "--Select--", "RAJASTHAN", "GUJARAT"/.test(l)), els.join("\n"));
  assert.ok(els.some((l) => /radio "No \(TPL\)"/.test(l)), els.join("\n"));
  assert.ok(!els.some((l) => /secret|HIDDEN/.test(l)), "a control nobody can see stays unlisted");
  assert.equal(els.filter((l) => / text /.test(l)).length, 1, "the widget's own search boxes are not listed");
});

test("a dependent list is waited for, and the page sees each choice", { timeout: 60_000 }, async () => {
  const { ref } = await open();
  const city = ref(/"ACC_CITY"/);
  const before = await pool.describe(id, city);
  await pool.act(id, "agent", { action: "select", ref: ref(/"ACC_STATE"/), value: "RAJASTHAN" });
  await pool.act(id, "agent", { action: "select", ref: city, value: "JAIPUR" });
  await pool.act(id, "agent", { action: "fill", ref: ref(/"No \(TPL\)"/), text: "checked" });
  await pool.act(id, "agent", { action: "fill", ref: ref(/"Front"/), text: "checked" });
  assert.equal((await pool.describe(id, city)).name, before.name, "the name does not change when the list reloads");
  assert.deepEqual(await page().evaluate(() => [ACC_STATE.value, ACC_CITY.value, n.checked, FRONT.checked, log, document.querySelector(".chosen-single span").textContent]),
    ["8", "1", true, true, ["state", "tpl0"], "RAJASTHAN"]);
});

test("a choice that is missing or ambiguous changes nothing", { timeout: 60_000 }, async () => {
  const { ref } = await open();
  await assert.rejects(pool.act(id, "agent", { action: "select", ref: ref(/"ACC_STATE"/), value: "Rajasthan State" }), /not in the list.*RAJASTHAN/);
  await pool.act(id, "agent", { action: "select", ref: ref(/"ACC_STATE"/), value: "RAJASTHAN" });
  await assert.rejects(pool.act(id, "agent", { action: "select", ref: ref(/"ACC_CITY"/), value: "DUP" }), /appears 2 times/);
  await assert.rejects(pool.act(id, "agent", { action: "fill", ref: ref(/"Yes \(TPL\)"/), text: "no" }), /pick the other one/);
  assert.deepEqual(await page().evaluate(() => [ACC_CITY.value, y.checked]), ["", false]);
});
