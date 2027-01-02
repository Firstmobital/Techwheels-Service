// What the lists of a Siebel page hold, read from the page's own elements: which rows, which row is selected, whether
// more pages exist. Runs INSIDE a page frame (serialised by Playwright), reads only, and changes nothing in the page.
// "name" is the word in front of the list's own buttons: "Service Requests:New" → Service Requests.
// A cell is found by the column part of its id (1_s_3_l_SR_Number → SR_Number): the order of the columns can differ.
export function pageLists() {
  const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
  const shown = (el) => el.getBoundingClientRect().height > 1;
  const column = (id) => /_l_(.+)$/.exec(id || "")?.[1] || "";
  const out = [];
  for (const box of document.querySelectorAll(".siebui-applet")) {
    if (!shown(box)) continue;
    const heads = [...box.querySelectorAll("th[role=columnheader]")].filter((h) => column(h.id));
    if (!heads.length || box.querySelector(".siebui-applet")) continue;
    const labels = {};
    for (const h of heads) if (getComputedStyle(h).display !== "none") labels[column(h.id)] = clean(h.innerText).replace(/\s*\(Sortable\)\s*/g, "") || column(h.id);
    const rows = [...box.querySelectorAll("tr.jqgrow")].filter(shown).map((r) => {
      const cells = {};
      for (const c of r.cells) {
        const k = column(c.id); if (!(k in labels)) continue;
        const v = clean(c.querySelector("input,textarea")?.value ?? (c.title || c.innerText));
        cells[k] = /^\d+_s_\d+_l_/.test(v) ? "" : v; // an empty cell is titled with its own id
      }
      return { selected: r.getAttribute("aria-selected") === "true" || r.classList.contains("ui-state-highlight"), cells };
    });
    const names = [...box.querySelectorAll("button[aria-label*=':']")].map((b) => b.getAttribute("aria-label").split(":")[0].trim());
    const on = (id) => !!box.querySelector(`[id^=${id}_pager]:not(.ui-state-disabled)`);
    out.push({ name: names[0] || clean(box.title), title: clean(box.title), counter: clean(box.querySelector(".siebui-row-counter")?.innerText), labels, rows, more: on("next"), before: on("prev") });
  }
  return out;
}
