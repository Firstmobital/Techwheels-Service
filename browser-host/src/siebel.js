// Reading lists in a Siebel Open UI application (Tata DMS), for look-up tools that run fixed steps.
//
// It can only read: open a screen, search, select a row, turn a page, read chosen columns. The only buttons it ever
// presses are "Search:Go" and a list's own Query and Go, and it types only into a search form or a list that is proven
// to be in search mode. Anything else is an error, so a changed page can never turn a search into a record edit.

import { pageLists } from "./lists.js";

const FIELD = /^[A-Za-z0-9_]{1,60}$/;
const fail = (m) => { throw new Error(m); };
const text = (v, name) => { const s = String(v ?? "").trim(); if (!s || s.length > 120) fail(`${name} is missing or too long.`); return s; };

// Waits until Siebel has nothing in progress (three quiet looks in a row).
export async function idle(page, max = 30_000) {
  const end = Date.now() + max;
  let quiet = 0;
  await page.waitForTimeout(300);
  while (Date.now() < end) {
    const busy = await page.evaluate(() => /siebui-busy/.test(`${document.documentElement.className} ${document.body?.className}`) || !!window.jQuery?.active).catch(() => true);
    quiet = busy ? 0 : quiet + 1;
    if (quiet >= 3) return;
    await page.waitForTimeout(150);
  }
  fail("The page is still busy. Try again.");
}

// Some titles start with a space, and some screens name a button "Go" instead of "Service Requests:Go".
const list = (page, title) => { const t = text(title, "list").replace(/["\\]/g, "\\$&"); return page.locator(`.siebui-applet[title="${t}"]:visible, .siebui-applet[title=" ${t}"]:visible`).first(); };
const named = (page, name) => page.locator(`.siebui-applet:visible:has(button[aria-label^="${text(name, "name").replace(/["\\]/g, "\\$&")}:"]):has(tr.jqgrow, th[role=columnheader])`).first();
const button = (box, name) => box.locator(`button[aria-label$=":${name}"]:visible:not([disabled]), button[aria-label="${name}"]:visible:not([disabled])`).first();

const OPS = {
  // A screen tab. Tabs that do not fit are in a drop-down that ignores scripts, so the window is made wide for the click.
  async screen(page, { name }) {
    // Right after the sign-in the tabs are still being drawn.
    await page.locator("#s_sctrl_tabScreen a:visible, #s_sctrl_tabScreen li[role=tab]:visible").first().waitFor({ timeout: 20_000 }).catch(() => {});
    await idle(page);
    const tab = page.locator("#s_sctrl_tabScreen a:visible, #s_sctrl_tabScreen li[role=tab]:visible", { hasText: new RegExp(`^\\s*${text(name, "name").replace(/[^\w ]/g, "\\$&")}\\s*$`) }).first();
    const size = page.viewportSize();
    const wide = !(await tab.count());
    if (wide) { await page.setViewportSize({ width: 5200, height: size.height }); await idle(page); }
    try {
      if (!(await tab.count())) fail(`The screen "${name}" was not found.`);
      await tab.click({ timeout: 15_000 });
      await idle(page);
    } finally { if (wide) await page.setViewportSize(size); }
  },
  // A link with exactly this text (a view, or the name of a record in a list).
  async link(page, { name }) {
    const a = page.locator("a:visible", { hasText: new RegExp(`^\\s*${text(name, "name").replace(/[^\w ]/g, "\\$&")}\\s*$`) }).first();
    if (!(await a.count())) fail(`The link "${name}" was not found.`);
    await a.click({ timeout: 15_000 });
    await idle(page);
  },
  // The Search form of a screen's home page. All its fields are set, so nothing of an earlier search stays.
  async search(page, { fields }) {
    const box = page.locator(".siebui-applet:visible", { has: page.locator('button[aria-label="Search:Go"]:visible') });
    if ((await box.count()) !== 1) fail("The search form was not found.");
    const names = await box.locator("button:visible").evaluateAll((b) => b.map((x) => x.getAttribute("aria-label") || ""));
    if (names.some((n) => !n.startsWith("Search:"))) fail("The search form looks different.");
    const want = Object.entries(fields || {});
    if (!want.length) fail("Say what to search.");
    for (const [name] of want) if ((await box.locator(`input[aria-label="${name.replace(/["\\]/g, "\\$&")}"]:visible`).count()) !== 1) fail(`The search field "${name}" was not found.`);
    const inputs = box.locator("input[type=text]:visible, input:not([type]):visible");
    for (let i = 0; i < (await inputs.count()); i++) {
      const el = inputs.nth(i);
      const value = String(fields[await el.getAttribute("aria-label")] ?? "").slice(0, 120);
      if ((await el.inputValue()) !== value) await el.fill(value, { timeout: 10_000 });
    }
    await button(box, "Go").click({ timeout: 15_000 });
    await idle(page, 60_000);
  },
  // A list's own query. Typing happens only when the list shows Go and Cancel and its boxes are empty.
  async query(page, { list: title, fields }) {
    const box = list(page, title);
    if (!(await box.count())) fail(`The list "${title}" was not found.`);
    const want = Object.entries(fields || {}).filter(([k]) => FIELD.test(k) || fail("Unknown column."));
    if (!want.length) fail("Say what to search.");
    if (!(await button(box, "Cancel").count())) { await button(box, "Query").click({ timeout: 15_000 }); await idle(page); }
    for (const [column, value] of want) {
      if (!(await button(box, "Cancel").count()) || !(await button(box, "Go").count())) fail("The list is not in search mode. Nothing was typed.");
      const rows = box.locator("tr.jqgrow:visible");
      if ((await rows.count()) !== 1) fail("The list is not in search mode. Nothing was typed.");
      const cell = rows.first().locator(`td[id$="_l_${column}"]`);
      if (!(await cell.locator("input").count())) { await cell.click({ timeout: 10_000 }); await idle(page); }
      const input = cell.locator("input").first();
      if (!(await input.count())) fail(`"${column}" cannot be searched.`);
      if (await input.inputValue()) fail("The search box is not empty. Nothing was typed.");
      await input.fill(String(value).slice(0, 120), { timeout: 10_000 });
    }
    await button(box, "Go").click({ timeout: 15_000 });
    await idle(page, 60_000);
  },
  // Selects a row, so that the lists below it show its details. "column" is a cell without a link in it.
  async row(page, { list: title, index, column }) {
    if (!FIELD.test(String(column))) fail("Unknown column.");
    const cell = list(page, title).locator("tr.jqgrow:visible").nth(Number(index) || 0).locator(`td[id$="_l_${column}"]`);
    if (!(await cell.count())) fail("That row was not found.");
    if (await cell.locator("a, input[type=checkbox]").count()) fail("That cell cannot be used to select the row.");
    await cell.click({ timeout: 15_000 });
    await idle(page);
  },
  // Selects the one row of a named list (see lists.js) that holds this value, through a cell without a link in it.
  async select(page, { name, value }) {
    const rows = named(page, name).locator("tr.jqgrow:visible").filter({ has: page.locator(`td[title="${text(value, "value").replace(/["\\]/g, "\\$&")}"]`) });
    if ((await rows.count()) !== 1) fail("That row was not found.");
    const cells = rows.first().locator("td:visible");
    let cell = null;
    for (let i = 0; !cell && i < (await cells.count()); i++) {
      const c = cells.nth(i);
      if (/_l_/.test(await c.getAttribute("id") || "") && !(await c.locator("a, input").count())) cell = c;
    }
    if (!cell) fail("That row has no cell that can be used to select it.");
    await cell.click({ timeout: 15_000 });
    await idle(page);
  },
  async next(page, { list: title, name }) {
    const next = (name ? named(page, name) : list(page, title)).locator("[id^=next_pager]:not(.ui-state-disabled)").first();
    if (!(await next.count())) fail("There is no next page.");
    await next.click({ timeout: 15_000 });
    await idle(page);
  },
  async read() {},
};

// Only the columns that were asked for leave the page: customer names and phone numbers are not returned by accident.
function readLists(want) {
  return want.map(({ list: title, columns }) => {
    const box = [...document.querySelectorAll(".siebui-applet")].find((a) => a.title.trim() === title && a.getBoundingClientRect().height > 1);
    if (!box) return { list: title, found: false, rows: [] };
    const missing = columns.filter((c) => ![...box.querySelectorAll("th[role=columnheader]")].some((h) => h.id.endsWith(`_l_${c}`)));
    const rows = [...box.querySelectorAll("tr.jqgrow")].map((r) => Object.fromEntries(columns.map((c) => {
      const cell = [...r.cells].find((x) => x.id.endsWith(`_l_${c}`));
      const v = cell?.querySelector("input")?.value ?? (cell?.title || cell?.innerText || "");
      return [c, v.replace(/\s+/g, " ").trim()];
    }))).filter((r) => Object.values(r).some(Boolean));
    return { list: title, found: true, missing, rows, more: !!box.querySelector("[id^=next_pager]:not(.ui-state-disabled)") };
  });
}

// One step, then what the lists show: { step, list, name, value, fields, index, column, read: [{ list, columns }], all }.
// all: true also returns every list of the page as lists.js reads it (for the job card checks).
export async function siebelStep(page, body = {}) {
  const run = Object.hasOwn(OPS, String(body.step)) ? OPS[body.step] : fail("Unknown step.");
  const read = Array.isArray(body.read) ? body.read.slice(0, 6) : [];
  for (const r of read) if (!Array.isArray(r.columns) || !r.columns.length || r.columns.some((c) => !FIELD.test(String(c)))) fail("Unknown column.");
  await run(page, body);
  await idle(page);
  return { view: await page.title().catch(() => ""), lists: await page.evaluate(readLists, read), ...(body.all === true ? { all: await page.evaluate(pageLists) } : {}) };
}
