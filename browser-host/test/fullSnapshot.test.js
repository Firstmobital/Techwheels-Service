// The full page view for employees on our own AI servers, next to the short one every other employee gets.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { snapshotFrame } from "../src/snapshot.js";

let browser; let page;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE }); page = await browser.newPage();
  await page.setContent(`<select aria-label="Color">${Array.from({ length: 90 }, (_, i) => `<option>Color ${i}</option>`).join("")}</select>
    <textarea aria-label="Notes">${"n".repeat(300)}END</textarea><input type="password" aria-label="Pin" value="secret">
    <div tabindex="0">${Array.from({ length: 600 }, (_, i) => `<button>Row ${i} ${"w".repeat(100)}Z${i}</button>`).join("")}</div>`);
});
after(() => browser?.close());

test("full: every element, value, choice and all text; passwords stay hidden", async () => {
  const s = await page.evaluate(snapshotFrame, { frameIndex: 0, full: true });
  const all = s.elements.join("\n");
  assert.equal(s.elements.length, 604);
  for (const x of ["Color 89", "nEND", "Z599"]) assert.ok(all.includes(x), x);
  assert.ok(s.text.includes("Z599"));
  assert.ok(all.includes("••••") && !JSON.stringify(s).includes("secret"));
  assert.ok(s.elements[3].length < 120 && s.elements[3].includes("…"), "a box around other controls does not repeat them all");
});

test("the short form is unchanged", async () => {
  const s = await page.evaluate(snapshotFrame, { frameIndex: 0 });
  assert.equal(s.elements.length, 400);
  assert.ok(s.elements[0].endsWith("and 50 more"));
  assert.ok(s.text.length <= 6000 && !s.elements.some((e) => e.includes("nEND")));
});
