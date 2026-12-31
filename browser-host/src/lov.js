// Choosing a value in a Siebel Open UI pick list (Service Type, Mode, Pickup & Drop...), in a form or in a list row.
//
// A list row redraws its cell when the cursor leaves it: the box is replaced by plain text. So the result is read from
// the cell (by its own id), not from the box that was filled. Only a choice the list offers is picked, by its exact text.
import { idle } from "./siebel.js";

const norm = (t) => String(t ?? "").replace(/[\s\u00a0]+/g, " ").trim();
const same = (a, b) => norm(a).toLowerCase() === norm(b).toLowerCase();
const MENU = "ul.ui-autocomplete:visible > li, ul.ui-menu:visible > li.ui-menu-item, [role=listbox]:visible [role=option]";
const EMPTY = /^no (search )?results|^no (matching )?records?/i;

export class LovError extends Error {}

// Questions the DMS asks when a choice is made (seen for Service Type "Accident", 31 Dec 2026). Each is only a reminder
// to the user; with Cancel the DMS takes the choice back. Nothing else is ever answered with OK here.
export const LOV_REMINDERS = ["kindly ensure to re-check correct contact details of this customer"];

// Where the field is: its cell (list row) or itself (form). Never a data-twref, a redraw drops that.
function place(ref) {
  const el = document.querySelector(`[data-twref="${CSS.escape(ref)}"]`);
  if (!el) return null;
  const td = el.closest("td[id]");
  if (td && td.closest("tr.jqgrow")) return { cell: td.id };
  const box = el.matches("input") ? el : el.querySelector("input");
  return box?.id ? { box: box.id } : box?.name ? { name: box.name } : null;
}
function shows(at) {
  const el = at.cell ? document.getElementById(at.cell) : at.box ? document.getElementById(at.box) : document.getElementsByName(at.name)[0];
  if (!el) return null;
  const box = el.matches("input") ? el : el.querySelector("input");
  return box ? box.value : (el.innerText || el.title || "");
}
const css = (s) => s.replace(/[^\w-]/g, (c) => `\\${c}`);

export async function lovPick(page, frame, ref, wanted) {
  const value = norm(wanted).slice(0, 120);
  const at = await frame.evaluate(place, String(ref));
  if (!at) throw new LovError("That field was not found. Take a new snapshot.");
  const cell = at.cell ? frame.locator(`[id="${at.cell}"]`) : null;
  const input = cell ? cell.locator("input").first() : at.box ? frame.locator(`[id="${at.box}"]`).first() : frame.locator(`input[name="${css(at.name)}"]`).first();
  const now = async () => norm(await frame.evaluate(shows, at).catch(() => ""));
  // Text in an open box may only have been typed, so it does not count as chosen.
  if (same(await now(), value) && !(cell && await input.isVisible().catch(() => false))) return { value: await now(), already: true };

  const edit = async () => {
    for (let i = 0; i < 3 && cell && !(await input.isVisible().catch(() => false)); i++) { await cell.click({ timeout: 10_000 }); await idle(page); }
    if (!(await input.isVisible().catch(() => false))) throw new LovError("The field could not be opened for editing. Nothing was chosen.");
  };
  const menu = async (ms) => {
    let last = [];
    for (const end = Date.now() + ms; Date.now() < end;) {
      const all = (await frame.locator(MENU).allInnerTexts().catch(() => [])).map(norm).filter(Boolean);
      if (all.length && all.join("|") === last.join("|") && !(all.every((t) => EMPTY.test(t)) && end - Date.now() > 1500)) return all;
      last = all;
      await page.waitForTimeout(250);
    }
    return last;
  };
  const icon = () => (cell || input.locator("xpath=..")).locator(".siebui-icon-dropdown:visible, .siebui-icon-pick:visible").first();
  const dialog = page.locator(".ui-dialog:visible", { has: page.locator("tr.jqgrow") }).last();

  // The whole list first (an empty box and its own icon), then the list narrowed by typing.
  const ways = [
    async () => { await input.fill(""); const i = icon(); if (await i.count()) await i.click({ timeout: 10_000 }); else await input.press("ArrowDown"); },
    async () => { await input.fill(""); await input.click(); await input.press("Alt+ArrowDown"); },
    async () => { await input.fill(""); await input.pressSequentially(value, { delay: 60 }); },
  ];
  const seen = new Set();
  for (const open of ways) {
    await edit();
    await open();
    const choices = (await menu(8_000)).filter((t) => !EMPTY.test(t));
    choices.forEach((c) => seen.add(c));
    const n = choices.findIndex((c) => same(c, value));
    if (n >= 0) {
      const items = frame.locator(MENU);
      for (let k = 0, count = await items.count(); k < count; k++) if (same(await items.nth(k).innerText(), value)) { await items.nth(k).click({ timeout: 10_000 }); break; }
    } else if (await dialog.count()) {
      const cells = dialog.locator("tr.jqgrow td");
      const texts = (await cells.allInnerTexts()).map(norm);
      const k = texts.findIndex((t) => same(t, value));
      texts.filter(Boolean).slice(0, 40).forEach((t) => seen.add(t));
      if (k < 0) {
        const close = dialog.locator("button[aria-label$=':Cancel'], .ui-dialog-titlebar-close").first();
        if (await close.count()) await close.click({ timeout: 10_000 });
        await idle(page);
        continue;
      }
      await cells.nth(k).click({ timeout: 10_000 });
      const ok = dialog.locator("button[aria-label$=':OK'], button[title$=':OK'], button:text-is('OK')").first();
      if (await ok.count()) await ok.click({ timeout: 10_000 });
    } else continue; // nothing usable: the next way starts with an empty box. Never Escape: in a list row it throws the row away.
    await idle(page);
    if (await input.isVisible().catch(() => false)) await input.press("Tab");
    await idle(page);
    if (same(await now(), value)) return { value: await now() };
  }
  // No list at all: the DMS also checks typed text itself when the cursor leaves the box, and drops what it does not know.
  if (!seen.size && cell) {
    await edit();
    await input.fill(value);
    await input.press("Tab");
    await idle(page);
    if (!(await input.isVisible().catch(() => false)) && same(await now(), value)) return { value: await now(), typed: true };
  }
  // Never leave half-typed text behind: it would be saved, or refused at the save.
  if (await input.isVisible().catch(() => false)) await input.fill("").catch(() => {});
  const list = [...seen];
  throw new LovError(list.length
    ? list.some((c) => same(c, value)) ? `"${value}" was picked from the list but the field does not keep it.`
      : `"${value}" is not one of the choices. The list offers: ${list.slice(0, 60).join(" | ")}.`
    : "The list opened without any choice.");
}
