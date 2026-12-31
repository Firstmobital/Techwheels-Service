// Runs INSIDE a page frame (serialised by Playwright). Tags the visible,
// interactive elements with data-twref="<frame>-<n>" and returns a compact
// description of each, plus the frame's visible text. Password values are
// never returned.
// full: nothing is left out (every element, value, choice and all text). Only the
// name of a box around other controls is cut, and marked "…": its text is in the
// page text anyway.
export function snapshotFrame({ frameIndex, full = false }) {
  const SEL = [
    "a[href]", "button", "input:not([type=hidden])", "select", "textarea",
    "[role=button]", "[role=link]", "[role=tab]", "[role=menuitem]", "[role=option]",
    "[role=checkbox]", "[role=combobox]", "[role=gridcell]", "[role=treeitem]",
    "[onclick]", "[contenteditable=true]", "[tabindex]:not([tabindex='-1'])",
  ].join(",");
  const clean = (s, n = 80) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return full ? t : t.slice(0, n); };
  const nameOf = (el) => { const t = clean(el.innerText); return full && t.length > 80 && el.querySelector(SEL) ? `${t.slice(0, 80)}…` : t; };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) > 0.05;
  };
  const labelOf = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const lb = el.getAttribute("aria-labelledby");
    if (lb) { const t = lb.split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" "); if (t.trim()) return t; }
    if (el.labels && el.labels.length) return Array.from(el.labels).map((l) => l.innerText).join(" ");
    return el.getAttribute("title") || el.getAttribute("placeholder") || el.getAttribute("alt") || "";
  };
  // Some pages hide the real control and draw their own: a "Chosen" dropdown
  // hides its <select>, styled radio buttons and check boxes hide the <input>.
  // The hidden control is the one that works, so it is listed in their place.
  const drawn = (el) => {
    if (el.tagName === "SELECT") { const box = el.nextElementSibling; return !!box?.classList.contains("chosen-container") && visible(box); }
    if (el.tagName === "INPUT" && ["radio", "checkbox"].includes(el.type)) return [...(el.labels || []), el.nextElementSibling].some((x) => x && visible(x));
    return false;
  };
  document.querySelectorAll("[data-twref]").forEach((el) => el.removeAttribute("data-twref"));
  const out = [];
  let n = 0;
  for (const el of document.querySelectorAll(SEL)) {
    if (!full && out.length >= 400) break;
    if (el.closest(".chosen-container") || (!visible(el) && !drawn(el))) continue;
    const ref = `${frameIndex}-${++n}`;
    el.setAttribute("data-twref", ref);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "select" ? "select" : tag === "textarea" ? "textbox" : tag === "input" ? (el.type || "text") : tag);
    let name = clean(labelOf(el)) || (tag === "select" ? "" : nameOf(el)) || clean(el.getAttribute("name") || el.id, 40);
    if (el.type === "radio" && el.name && name !== el.name) name = `${name} (${clean(el.name, 40)})`; // "Yes" alone does not say which question
    let value = "";
    if (tag === "input" || tag === "textarea") value = el.type === "password" ? (el.value ? "••••" : "") : clean(el.value, 60);
    else if (tag === "select") value = clean(el.options[el.selectedIndex]?.text, 60);
    const flags = [el.disabled ? "disabled" : "", el.readOnly ? "readonly" : "", el.checked ? "checked" : "", document.activeElement === el ? "focused" : ""].filter(Boolean).join(",");
    let choices = "";
    if (tag === "select") {
      const most = full ? Infinity : 40;
      const all = Array.from(el.options, (o) => clean(o.text)).filter(Boolean);
      choices = ` choices: ${all.slice(0, most).map((t) => JSON.stringify(t)).join(", ") || "(none)"}${all.length > most ? ` and ${all.length - most} more` : ""}`;
    }
    out.push(`[${ref}] ${role} "${name}"${value ? ` value="${value}"` : ""}${flags ? ` (${flags})` : ""}${choices}`);
  }
  const text = clean(document.body?.innerText || "", 6000);
  return { elements: out, text };
}

// Describes one tagged element (for policy checks and recordings).
export function describeRef(ref) {
  const el = document.querySelector(`[data-twref="${CSS.escape(ref)}"]`);
  if (!el) return null;
  const clean = (s, n = 80) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const tag = el.tagName.toLowerCase();
  // A dropdown is named by its label or field name, never by its choices (they can reload).
  let name = clean(el.getAttribute("aria-label") || (el.labels && el.labels[0]?.innerText) || el.getAttribute("title") || (tag === "select" ? "" : el.innerText || el.value) || el.getAttribute("placeholder") || el.getAttribute("name") || (tag === "select" ? el.id : ""));
  if (el.type === "radio" && el.name && name !== el.name) name = `${name} (${clean(el.name, 40)})`;
  const type = String(el.type || "").toLowerCase();
  const role = String(el.getAttribute("role") || "").toLowerCase();
  // Can this element change data? (text entry, dropdowns, check boxes, editable regions)
  const editable = (tag === "input" && !["button", "submit", "reset", "image", "hidden"].includes(type)) || tag === "textarea" || tag === "select"
    || el.isContentEditable || ["textbox", "combobox", "checkbox", "radio", "switch", "spinbutton", "searchbox"].includes(role);
  const readonly = !!(el.readOnly || el.disabled || el.getAttribute("aria-readonly") === "true" || el.getAttribute("aria-disabled") === "true");
  return { tag, type, role, name, password: type === "password", editable, readonly, toggle: ["checkbox", "radio"].includes(type) || ["checkbox", "radio", "switch"].includes(role) };
}

// Is this field part of a Siebel form that is in QUERY mode right now? Text typed
// there is a search criterion; the same box in a normal record is an edit that
// Siebel saves by itself. Proven only from the field's own form (applet):
//   - it shows both of its own "<form>:Go" and "<form>:Cancel" buttons, and
//   - every text box in it is empty (an open record is not).
// Anything else, including unknown markup, answers ok: false with the reason,
// and the caller must treat the field as a record field.
export function queryModeRef(ref) {
  const no = (reason) => ({ ok: false, reason });
  const el = document.querySelector(`[data-twref="${CSS.escape(ref)}"]`);
  if (!el) return no("the field is gone");
  const TEXT = "input:not([type]), input[type=text], input[type=search], input[type=number], input[type=tel], textarea";
  if (!el.matches(TEXT) || el.readOnly || el.disabled) return no("not an editable text box");
  const form = el.closest('.siebui-applet, [id^="S_A"]') || el.closest('form[name^="SWEForm"]');
  if (!form) return no("the field is not inside a recognised form");
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    const st = getComputedStyle(e);
    return r.width >= 2 && r.height >= 2 && st.visibility !== "hidden" && st.display !== "none";
  };
  const buttons = Array.from(form.querySelectorAll("button, a, input[type=button], [role=button]"))
    .filter((b) => visible(b) && !b.disabled && b.getAttribute("aria-disabled") !== "true")
    .map((b) => /^(.+):\s*(Go|Cancel)$/i.exec(String(b.getAttribute("aria-label") || b.getAttribute("title") || b.innerText || "").replace(/\s+/g, " ").trim()))
    .filter(Boolean)
    .map((m) => [m[1].trim().toLowerCase(), m[2].toLowerCase()]);
  const names = new Set(buttons.map(([f]) => f));
  if (names.size !== 1) return no(names.size ? "more than one form was found around the field" : "the form shows no Go and Cancel buttons");
  const kinds = new Set(buttons.map(([, k]) => k));
  if (!kinds.has("go") || !kinds.has("cancel")) return no("the form does not show both Go and Cancel");
  const filled = Array.from(form.querySelectorAll(TEXT)).filter((i) => String(i.value || "").trim());
  if (filled.length) return no("the form is not empty");
  return { ok: true };
}

// Describes the element at viewport point (x, y), for human takeover clicks.
export function describePoint([x, y]) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const clean = (s, n = 80) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  return { tag: el.tagName.toLowerCase(), type: el.type || "", name: clean(el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || el.value || el.getAttribute("placeholder") || el.getAttribute("name")), password: el.type === "password" };
}

// Is this choice in the dropdown yet? (Lists often load after another choice.)
export function hasOption([ref, wanted]) {
  const el = document.querySelector(`[data-twref="${CSS.escape(ref)}"]`);
  const n = (t) => String(t || "").replace(/\s+/g, " ").trim();
  return !!el && Array.from(el.options || []).some((o) => n(o.text) === n(wanted) || o.value === wanted);
}

// Chooses one option exactly (visible text, or value) in a dropdown, also when a
// widget hides it. Answers { ok } or { ok: false, choices } without changing anything.
export function chooseOption([ref, wanted]) {
  const el = document.querySelector(`[data-twref="${CSS.escape(ref)}"]`);
  const n = (t) => String(t || "").replace(/\s+/g, " ").trim();
  if (!el || el.tagName !== "SELECT") return { ok: false, reason: "That element is not a dropdown." };
  if (el.disabled) return { ok: false, reason: "That dropdown is disabled." };
  const all = Array.from(el.options);
  const byText = all.filter((o) => n(o.text) === n(wanted));
  if (byText.length > 1) return { ok: false, reason: `"${wanted}" appears ${byText.length} times in the list.` };
  const opt = byText[0] || all.find((o) => o.value === wanted);
  if (!opt || opt.disabled) {
    const words = n(wanted).toLowerCase().split(" ").filter((w) => w.length > 2);
    const near = all.filter((o) => words.some((w) => n(o.text).toLowerCase().includes(w)));
    return { ok: false, reason: `"${wanted}" is not in the list.`, choices: (near.length ? near : all).slice(0, 40).map((o) => n(o.text)).filter(Boolean), total: all.length };
  }
  opt.selected = true;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.dispatchEvent(new CustomEvent("chosen:updated"));
  return { ok: true };
}

// Ticks, unticks or picks a check box or radio button, also when its styling hides it.
export function setToggle([ref, on]) {
  const el = document.querySelector(`[data-twref="${CSS.escape(ref)}"]`);
  if (!el) return { ok: false, reason: "That element is gone (the page changed). Take a new snapshot." };
  if (el.disabled) return { ok: false, reason: "That box is disabled." };
  if (el.checked !== on) el.click();
  return el.checked === on ? { ok: true } : { ok: false, reason: "The page did not accept that choice." };
}
