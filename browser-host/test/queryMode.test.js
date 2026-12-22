// Search mode ("query mode") is proven from the field's own Siebel form, and
// checked again when typing. Everything else must count as a record edit.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { BrowserPool } from "../src/pool.js";

const btn = (name) => `<button aria-label="${name}">${name.split(":")[1]}</button>`;
const box = (name, value = "", extra = "") => `<input type="text" aria-label="${name}" value="${value}" ${extra}>`;
const form = (inner, id = "S_A2") => `<div id="${id}" class="siebui-applet">${inner}</div>`;
const LIST = form(`${btn("Sourcing Opportunities:Go")}${box("Starting with")}`, "S_A1");
const GO = btn("Sourcing Opportunity:Go"), CANCEL = btn("Sourcing Opportunity:Cancel");
const REG = box("Registration Number"), CH = box("Chassis No");
const PAGES = {
  query: LIST + form(GO + CANCEL + REG + CH),
  record: LIST + form(btn("Sourcing Opportunity:Query") + box("Registration Number", "RJ14AA0001") + CH),
  blankRecord: LIST + form(btn("Sourcing Opportunity:Query") + REG + CH),
  filled: LIST + form(GO + CANCEL + REG + box("Chassis No", "ABC123")),
  goOnly: form(GO + REG),
  hiddenCancel: form(`${GO}<span style="display:none">${CANCEL}</span>${REG}`),
  disabledCancel: form(`${GO}<button disabled aria-label="Sourcing Opportunity:Cancel">Cancel</button>${REG}`),
  otherForm: form(GO + CANCEL + CH, "S_A1") + form(btn("Vehicle:Query") + REG),
  noForm: `<div>${GO}${CANCEL}${REG}</div>`,
  mixed: form(GO + btn("Vehicle:Cancel") + REG),
  readonly: form(GO + CANCEL + box("Registration Number", "", "readonly")),
  sweForm: `<form name="SWEForm2_0">${GO}${CANCEL}${REG}</form>`,
};
let site, base, dataDir, pool;
const id = "agent-q";

before(async () => {
  site = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(`<title>t</title>${PAGES[req.url.slice(1)] || ""}`); });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${site.address().port}`;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "bhq-"));
  pool = new BrowserPool({ chromium, dataDir, executablePath: process.env.BROWSER_EXECUTABLE });
});
after(async () => { await pool.close(id); site.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

const go = async (name) => {
  await pool.act(id, "agent", { action: "goto", url: `${base}/${name}`, allowedHosts: ["127.0.0.1"] });
  const snap = await pool.snapshot(id);
  const line = snap.frames[0].elements.find((l) => l.includes('"Registration Number"'));
  return /^\[([\d-]+)\]/.exec(line)[1];
};
const value = () => pool.sessions.get(id).page.locator('[aria-label="Registration Number"]').inputValue();

test("only an empty form showing its own Go and Cancel is in search mode", { timeout: 60_000 }, async () => {
  for (const name of Object.keys(PAGES)) {
    const d = await pool.describe(id, await go(name));
    assert.equal(d.query.ok, ["query", "sweForm"].includes(name), `${name}: ${JSON.stringify(d.query)}`);
    if (!d.query.ok) assert.ok(d.query.reason, name);
  }
});

test("typing that relies on search mode is refused once the form leaves it", { timeout: 60_000 }, async () => {
  let ref = await go("query");
  await pool.act(id, "agent", { action: "fill", ref, text: "RJ14CU1323", requireQueryMode: true });
  assert.equal(await value(), "RJ14CU1323");
  ref = await go("query");
  await pool.sessions.get(id).page.evaluate(() => { document.querySelector('[aria-label$=":Cancel"]').remove(); });
  await assert.rejects(pool.act(id, "agent", { action: "fill", ref, text: "X", requireQueryMode: true }), /not in search mode/);
  assert.equal(await value(), "", "nothing was typed");
  // An approved edit of a normal record still works.
  ref = await go("record");
  await assert.rejects(pool.act(id, "agent", { action: "fill", ref, text: "X", requireQueryMode: true }), /not in search mode/);
  assert.equal(await value(), "RJ14AA0001");
  await pool.act(id, "agent", { action: "fill", ref, text: "RJ14AA0002" });
  assert.equal(await value(), "RJ14AA0002");
});
