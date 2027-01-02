// Browser tools: drive the agent's own persistent Chromium on the browser host.
// Configured per agent in access.browser:
//   { allowed_hosts: ["evcarsdms.inservices.tatamotors.com"],   // where it may navigate
//     start_url: "https://…",                                    // optional
//     credentials: ["tata-ev-dms"],                              // vault entries it may fill
//     deny_texts: ["Generate OTP", "Online Payment"],             // never clicked
//     approve_texts: ["Create Opportunity", "Qualify"],           // a person approves first
//     approve_keys: ["Control+s"],                                // key presses that save/submit
//     edit_approval: true,              // typing/choosing in a record field needs approval
//                                       // (default on when approve_texts are set): Siebel
//                                       // saves a changed field as soon as the page moves on
//     free_fields: ["Find", "Starting with"],                     // search boxes typed freely
//     query_fields: ["Registration Number"],                      // typed freely ONLY while the browser
//                                       // host proves the field's form is in Siebel query mode
//     accept_dialogs: { "Job Card:New Job Card": ["SR changes are not allowed"] },
//                                       // OK/Cancel questions a button raises that are
//                                       // answered OK, by wording (several in a row)
//     txn_actions: { "Sales Order": "sales_order" },              // once per subject, ledgered
//     login: { credential: "tata-ev-dms" },                       // used by browser_login/recovery
//     auto_recover: true }                                        // reset a frozen page by itself
// Passwords come from the credential vault and go straight into the page via
// the browser host; tool results only ever say that a field was filled.
import { clip } from "../adapters/transcript.js";
import { frameUntrusted } from "../untrusted.js";
import { isSelfHosted, textLimit } from "../selfHostedPolicy.js";
import { counter, factsText, isJobCardTask, jobCardBlock, ownerSr, SR_LIST } from "../pageFacts.js";
import { proofEnforced } from "../jobCardProof.js";
import { createBrowserClient, browserConfig } from "../browser/client.js";
import { browserSessionId, dmsLoginCredential } from "../dmsBrowser.js";
import { managedDms, noteClick, noteEdit, noteTyped } from "../dmsLogin.js";
import { liveAuthorization, checkAuthorisedEdit, workflowPolicy } from "./liveAuth.js";

// A page is not screenshotted while it shows a password field or an editable
// OTP / passcode entry box. A list that merely has an "OTP" column (e.g. the
// Payments list on a Sales Order) is fine.
export function sensitiveScreen(snap) {
  const lines = (snap?.frames || []).flatMap((f) => f.elements || []);
  return lines.some((l) => {
    const m = String(l).match(/^\[[^\]]+\] (\S+) "([^"]*)"(.*)$/);
    if (!m) return false;
    const [, role, name, rest] = m;
    if (role === "password" || rest.includes('value="••••"')) return true;
    const editable = ["text", "tel", "number", "textbox", "search"].includes(role) && !/\((?:[^)]*,)?(?:readonly|disabled)/.test(rest);
    return editable && /\b(otp|one[- ]time|passcode|password)\b/i.test(name);
  });
}

export function browserPolicy(agent) {
  const b = agent?.access?.browser || {};
  const list = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  return {
    allowedHosts: list(b.allowed_hosts).map((h) => h.toLowerCase()),
    startUrl: typeof b.start_url === "string" ? b.start_url : "",
    credentials: list(b.credentials),
    denyTexts: list(b.deny_texts),
    approveTexts: list(b.approve_texts),
    approveKeys: list(b.approve_keys),
    editApproval: b.edit_approval === false ? false : (b.edit_approval === true || list(b.approve_texts).length > 0),
    freeFields: list(b.free_fields),
    queryFields: list(b.query_fields),
    txnActions: Object.fromEntries(Object.entries(b.txn_actions && typeof b.txn_actions === "object" ? b.txn_actions : {})
      .map(([k, v]) => [String(k).trim(), String(v).trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_")]).filter(([k, v]) => k && v)),
    acceptDialogs: Object.fromEntries(Object.entries(b.accept_dialogs && typeof b.accept_dialogs === "object" && !Array.isArray(b.accept_dialogs) ? b.accept_dialogs : {})
      .map(([k, v]) => [String(k).trim(), list(v)]).filter(([k, v]) => k && v.length)),
    loginCredential: typeof b.login?.credential === "string" && list(b.credentials).includes(b.login.credential) ? b.login.credential : (list(b.credentials)[0] || ""),
    autoRecover: b.auto_recover !== false,
  };
}

// Search boxes the agent may type into freely: exact label match only, so a
// record field that merely contains the word ("Find Date") is not free.
export function isFreeField(d, freeFields) {
  if (!d) return false;
  if (d.readonly) return true;
  const n = norm(d.name);
  const c = compact(d.name);
  return !!n && freeFields.some((f) => norm(f) === n || (compact(f) && compact(f) === c));
}
// A record field that is a search box right now: named in query_fields (exact
// label) and proven by the browser host to be in a form in query mode.
export function isQueryField(d, policy) {
  return !!d && d.query?.ok === true && d.editable !== false && !d.readonly && !d.password && isFreeField({ name: d.name }, policy.queryFields);
}
// Does changing this element (typing, choosing, ticking) need a person's approval?
export function editNeedsApproval(d, policy) {
  if (!policy.editApproval) return false;
  if (!d) return true; // unknown element: fail closed
  if (d.editable === false && !d.toggle) return false;
  return !isFreeField(d, policy.freeFields);
}
// Exact label only (spacing/punctuation-insensitive): a "Sales Orders" view tab
// must not be ledgered as the "Sales Order" step itself. Approval rules still
// match loosely, so such tabs still ask first.
// Siebel names a button after its applet: "Quotes:Auto Quote", "Orders:Sales
// Order". Such a name is the "Auto Quote" / "Sales Order" step too (a label
// that itself contains ":" , like "Payments:New", still matches only whole).
export function txnKind(name, txnActions) {
  const n = norm(name);
  const c = compact(name);
  if (!n) return null;
  const tail = n.includes(":") ? n.slice(n.lastIndexOf(":") + 1).trim() : null;
  const label = Object.keys(txnActions).find((t) => norm(t) === n || (compact(t) && compact(t) === c)
    || (tail && !t.includes(":") && (norm(t) === tail || (compact(t) && compact(t) === compact(tail)))));
  return label ? txnActions[label] : null;
}

// The dialog wordings configured for exactly this button.
export function dialogTextsFor(name, acceptDialogs) {
  const n = norm(name);
  const key = n && Object.keys(acceptDialogs || {}).find((k) => norm(k) === n);
  return key ? acceptDialogs[key] : [];
}

const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
// Key presses that commit a record (e.g. Siebel's Ctrl+S) need the same approval
// as the Save button; compared case-insensitively, modifiers in any order.
const keyId = (k) => String(k || "").split("+").map((p) => p.trim().toLowerCase()).filter(Boolean).sort().join("+");
export function keyNeedsApproval(key, keys) {
  const id = keyId(key);
  return !!id && keys.some((k) => keyId(k) === id);
}

// Also matches when spacing or punctuation differs ("AutoQuote", "Auto-Quote",
// "Sales\u00a0Order" all match "Auto Quote" / "Sales Order"), so a label variant
// can never slip past an approval or deny rule.
const compact = (s) => norm(s).replace(/[^\p{L}\p{N}]+/gu, "");
// A text matches an element name that contains it. A text starting with "="
// matches only the whole name (e.g. "=Vehicle Allotment" blocks that button
// but not the tab "Booking Details & Vehicle Allotment").
export function matchesText(name, texts) {
  const n = norm(name);
  const c = compact(name);
  if (!n) return null;
  return texts.find((t) => {
    const raw = String(t || "");
    if (raw.startsWith("=")) { const e = raw.slice(1); return !!compact(e) && (n === norm(e) || c === compact(e)); }
    return n.includes(norm(raw)) || (compact(raw) && c.includes(compact(raw)));
  }) || null;
}

// Reloading the DMS start page while this same browser is still signed in
// starts a second Siebel session for the same login, and Siebel answers with a
// "Session Warning: another session is active". So a request for the start
// page is answered with the page the agent is already signed in on.
const START_PATHS = new Set(["", "/", "/showroom", "/siebel/app/showroom/enu", "/workshop", "/siebel/app/workshop/enu"]);
export function reuseSignedInPage(currentUrl, target, startUrl = "") {
  let cur, want;
  try { cur = new URL(String(currentUrl || "")); want = new URL(String(target || startUrl || "")); } catch { return false; }
  if (!/^https?:$/.test(cur.protocol) || cur.host !== want.host) return false;
  if (!/\/siebel\/app\//i.test(cur.pathname)) return false;
  if (/SWECmd=(Logoff|Login)|SWECmd=Start/i.test(cur.search) || /login|logoff|logout/i.test(cur.pathname)) return false;
  const cmd = want.searchParams.get("SWECmd");
  const isStart = (startUrl && String(target || startUrl) === startUrl) || (START_PATHS.has(want.pathname.replace(/\/+$/, "")) && (!cmd || /^start$/i.test(cmd)));
  return !!isStart;
}

// The page's own word for an input field is "text". Our small models read that as a label and look for "the real field".
export const plainFields = (snap) => ({ ...snap, frames: (snap.frames || []).map((f) => ({ ...f, elements: (f.elements || []).map((l) =>
  l.replace(/^(\[\d+-\d+\]) (?:text|tel|email|number) (".*)$/s, (_m, ref, rest) => `${ref} textbox ${rest}${/" value="/.test(rest) ? "" : " (empty)"}`)) })) });

// A Siebel list shows 10 rows and says "Service Requests 1 - 10 of 10+" somewhere in a long page. Our own small models
// overlook that and report "nothing there" from the first rows. Returns the rows shown of each list that has more than this.
export const listRows = (snap, title) => (snap?.frames || []).flatMap((f) => [...String(f.text || "").matchAll(/((?:[A-Z][\w.#/]*\s+){0,3}[A-Z][\w.#/]*)\s+(\d+) - (\d+) of (\d+)(\+?)/g)]
  .map((m) => ({ list: m[1].replace(/\s+/g, " "), from: +m[2], to: +m[3], of: +m[4], open: m[5] === "+", next: (f.elements || []).some((l) => /"(Next|Last) record set"/.test(l)) })))
  .filter((x) => !title || x.list.endsWith(title));
// The cells of a long list are left out of the elements: the text has the same values, and a page is then half as long.
// Links stay. Once a new row was made, its own cells are shown: it is the row with a number in none of the pages read before.
// Only the service request list above its "… record set" buttons is shortened; the lists under it stay whole.
const SR_LINK = /^\[\d+-\d+\] link "(SR-[^"]+)"/;
const shortList = (snap, known, made) => ({ ...snap, frames: (snap.frames || []).map((f) => {
  const all = f.elements || []; const end = all.findIndex((l) => / record set"/.test(l));
  if (end < 0) return f;
  let keep = () => false;
  if (made) {
    const links = all.slice(0, end).flatMap((l, k) => (SR_LINK.test(l) ? [[k, SR_LINK.exec(l)[1]]] : []));
    const at = links.findIndex(([, no]) => !known.has(no));
    if (at < 0) return f; // the new row cannot be told apart: show everything
    const next = links[at + 1]?.[0] ?? end;
    keep = (k) => k >= links[at][0] - 4 && k < next;
  }
  return { ...f, elements: all.filter((l, k) => k >= end || keep(k) || !/^\[\d+-\d+\] (?:gridcell(?! "SR-)|grid) /.test(l)) }; // one cell per row stays, to select the row
}) });
// The lists under the service request list belong to the selected row, which only the page title names.
export const selectedSr = (snap) => ownerSr(snap?.title);
const ownerNote = (snap) => {
  const sr = selectedSr(snap);
  if (!sr || !listRows(snap, "Service Requests").length) return snap;
  return { ...snap, note: [snap.note, `THE SELECTED ROW IS ${sr}. The lists under the Service Requests list (Customer Complaints, Job Card, Performed Jobs) belong to ${sr} only. For another row, click its SR number cell first, wait and take a new browser_snapshot.`].filter(Boolean).join(" ") };
};
const moreRows = (snap) => {
  const cut = listRows(snap).filter((x) => x.next && (x.open || x.to < x.of));
  if (!cut.length) return snap;
  const say = cut.map((x) => `"${x.list}" shows only rows ${x.from} - ${x.to} of ${x.of}${x.open ? "+ (the + means: more rows exist)" : ""}`).join("; ");
  return { ...snap, note: [snap.note, `NOT ALL ROWS ARE ON THIS PAGE. ${say}. The rows are not sorted by date: the newest can be on another page. Click "Next record set" and read each page, until the counter has no "+" and you have read up to the last row, before you decide that something does not exist.`].filter(Boolean).join(" ") };
};

// facts: what the program itself read from the page. They come first, so they are never cut off.
export function formatSnapshot(snap, limit = clip, facts = "") {
  const head = [`URL: ${snap.url}`, `Title: ${snap.title}`, snap.pages > 1 ? `Open pages: ${snap.pages} (browser_switch_page to change)` : "", ...(snap.dialogs || []).map((d) => `Dialog (${d.action}): ${d.message}`), snap.note ? `Note: ${snap.note}` : ""].filter(Boolean);
  const body = (snap.frames || []).map((f) => `--- frame ${f.frame}${f.frame ? ` (${f.url})` : ""}\nElements:\n${f.elements.join("\n") || "(none)"}\nText:\n${f.text}`).join("\n");
  return `${head.join("\n")}\n${frameUntrusted(`${facts ? `${facts}\n` : ""}${limit(body, 26000)}`, `the web page ${snap.url}`)}`;
}

export function browserTools({ agent, cfg, store, task = null, clientFactory = createBrowserClient }) {
  const conf = browserConfig(cfg);
  const policy = browserPolicy(agent);
  if (!conf || !policy.allowedHosts.length) return [];
  const client = clientFactory(conf);
  const id = browserSessionId(agent);
  const described = new Map(); // ref → element description, from validation (for previews)
  const op = "browser_act";
  const busy = (err) => (err.status === 409 ? "A person has taken control of this browser. Wait (browser_wait) and try again; do not work around it." : err.status === 423 ? err.message : `Browser error: ${err.message}`);
  // A live booking run whose browser keeps failing (host down, page errors)
  // stops and tells the owner, instead of hammering the DMS.
  const live = task?.input?.live === true;
  let errStreak = 0;
  let alerted = false;
  const browserAlert = async (what) => {
    if (alerted || !live || !store.notifyAgent) return;
    alerted = true;
    await store.notifyAgent(agent.id, `ai_os.browser.failing:${task.id}`, `${agent.name}: browser problem — ${subject || task.title || "live run"}`,
      clip(`The agent's browser is failing during a live booking run: ${what}. The run stops and reports; nothing is retried blindly. Check AI OS → Browser and System Health.`, 1500),
      { kind: "ai_os_browser_failing", subject }, task.id).catch(() => {});
    await store.log?.({ actor_type: "agent", actor_agent: agent.id, action: "browser.failing", entity_type: "task", entity_id: task.id, summary: clip(`${agent.name}: browser failing during a live run: ${what}`, 480) });
  };
  const run = async (fn) => {
    try {
      const r = await fn();
      if (!r?.is_error) errStreak = 0;
      return r;
    } catch (err) {
      if (err.status !== 409 && err.status !== 423) errStreak += 1;
      if (errStreak >= 3) {
        await browserAlert(`${errStreak} browser errors in a row (last: ${clip(String(err.message || err), 200)})`);
        return { content: `${busy(err)}\nThe browser has failed ${errStreak} times in a row. Stop here and report what was done; a person has been told.`, is_error: true };
      }
      return { content: busy(err), is_error: true };
    }
  };
  const recovery = workflowPolicy(agent)?.recovery || null;
  // While an earlier transaction of this booking has an uncertain outcome
  // (its run stopped mid-step), no further transaction is allowed: the run
  // must first find it in the application and record it, or a person decides.
  const uncertainTxn = async (kind) => {
    if (!store.bookingLedger) return null;
    const rows = await store.bookingLedger(subject).catch(() => null);
    if (!rows) return "The transaction ledger could not be read, so nothing transactional is allowed now. Stop and report.";
    const u = rows.find((r) => r.kind !== kind && (r.status === "unknown" || (r.status === "started" && r.task_id !== (task?.id || null))));
    if (!u) return null;
    return recovery
      ? `An earlier ${u.kind} step for ${subject} has an uncertain outcome (${u.status}). Find it in the application: if it exists, record it with booking_progress "record" (with its number); if the screen shows it was not created, record that with booking_progress "not_created", then continue.`
      : `An earlier ${u.kind} step for ${subject} has an uncertain outcome (${u.status}). Find it in the application and record it; if it is not there, stop and report: a person decides.`;
  };
  const after = (r) => `${r.note ? `${r.note}\n` : ""}Now at: ${r.title || ""} ${r.url || ""}${(r.dialogs || []).length ? `\nRecent dialogs: ${r.dialogs.map((d) => `${d.action} "${d.message}"`).join("; ")}` : ""}\nTake a new browser_snapshot before using element refs again.`;

  // Our own small models take "recorded" for "made". When the application's own error (SBL-…) answered the click, they are
  // told that nothing was made. The rule stays: the button works once.
  const refusals = new Map(); // kind → the application's message
  const refusedText = (kind) => `The application REFUSED this ${kind} click, so nothing was made: there is no number, and the result is not OPENED or EXISTS. It said: "${refusals.get(kind)}". The button is not allowed again in this run. Do what your instructions say for a refused click, with this message as the reason.`;

  // The job card button works once, and our own small models sometimes skip a step before it. So their first click is
  // answered with what the page they read still shows as missing. After one more look at the page the click goes through,
  // whatever they decide.
  let pageRead = null; let checkedPage;
  const checkFirst = (name) => {
    if (checkedPage !== undefined && checkedPage !== pageRead) return null;
    checkedPage = pageRead;
    const frames = plainFields(pageRead || {}).frames;
    const empty = [...new Set(frames.flatMap((f) => f.elements).filter((l) => / (textbox|combobox) "/.test(l) && !/ value="/.test(l) && !/readonly|disabled/.test(l))
      .map((l) => / (?:textbox|combobox) "(.*?)"/s.exec(l)?.[1]).filter(Boolean))].slice(0, 60);
    const lists = frames.flatMap((f) => [...String(f.text || "").matchAll(/((?:\S+\s+){0,5})No Records/g)].map((m) => `"${clip(m[0].replace(/\s+/g, " "), 120)}"`)).slice(0, 10);
    return `AI OS held this click on purpose. Nothing is wrong with the page, and the click is not used up. ${selectedSr(pageRead) ? `The page is at ${selectedSr(pageRead)}: the job card would be made for that one. ` : ""}"${name}" works only once, and the page you read last still shows:\n- Lists without a line: ${lists.join("; ") || "none"}\n- Empty fields: ${empty.join(", ") || "none"}\nWhich of these do your instructions tell you to fill or add BEFORE this click? Do those now and save. Then call browser_snapshot, see that they are there, and click "${name}" again: it will then be done.`;
  };

  // A new service request needs the whole search result: an accident SR on an unread page would be made a second time.
  let rowsRead = new Set(); let lastRow = 0; let moreToRead = false;
  const knownSrs = new Set(); let srMade = false; // SR numbers seen before the New click
  const forgetRows = () => { rowsRead = new Set(); lastRow = 0; moreToRead = false; };
  const noteRows = (snap) => {
    const own = (snap.lists || []).find((l) => l.name === SR_LIST); const c = counter(own);
    const x = c ? { ...c, next: own.more } : isSelfHosted(agent) ? listRows(snap, "Service Requests")[0] : null;
    if (!x) return;
    if (!srMade) for (const l of (snap.frames || []).flatMap((f) => f.elements || [])) if (SR_LINK.test(l)) knownSrs.add(SR_LINK.exec(l)[1]);
    for (let k = x.from; k <= x.to; k++) rowsRead.add(k);
    if (!x.open) lastRow = x.of;
    moreToRead = x.next || moreToRead;
  };
  const unreadRows = () => {
    if (!moreToRead || (lastRow && rowsRead.size >= lastRow)) return null;
    return `Nothing was clicked: you have read only ${rowsRead.size} rows of the search result${lastRow ? ` of ${lastRow}` : ", and there are more"}. The service request you need may already exist on a page you have not read. Click "Next record set" (or "Previous record set") in the Service Requests list, take a browser_snapshot, and go on until you have read every row. Only then decide.`;
  };

  // For other providers than our own these two checks only watch and log until job_card_proof is "enforce" (jobCardProof.js).
  const held = async (button, why) => {
    const on = proofEnforced(await Promise.resolve(store.getSettings?.()).catch(() => null), false);
    if (!on) await Promise.resolve(store.log?.({ actor_type: "runner", actor_agent: agent.id, action: "job_card.would_block", entity_type: "task", entity_id: task?.id, summary: clip(`Only watched, "${button}" was allowed: ${why}`, 480) })).catch(() => {});
    return on;
  };

  const describeForPolicy = async (ref) => {
    const d = await client.describe(id, String(ref));
    described.set(String(ref), d);
    return d;
  };
  const label = (ref) => {
    const d = described.get(String(ref));
    return d ? `${d.tag || "element"} "${clip(String(d.name || "").replace(/\s+/g, " ").trim(), 60)}"` : `element ${ref}`;
  };
  const shown = (t, n = 60) => JSON.stringify(clip(String(t ?? "").replace(/\s+/g, " "), n));
  const fieldName = (ref) => { const d = described.get(String(ref)); return d ? `"${clip(String(d.name || "").replace(/\s+/g, " ").trim(), 60) || `field ${ref}`}"` : `field ${ref}`; };
  const queryHint = policy.queryFields.length ? ` In a record form, ${policy.queryFields.join(" or ")} can be typed without approval only in search mode: click the form's Query button, check that its boxes are empty and Go and Cancel show, use browser_type for ONE field, then click Go.` : "";
  const searchHint = (policy.freeFields.length ? `To search, type only into the search fields (${policy.freeFields.join(", ")}) and press Enter, or open a record from a list.` : "To search, use the application's search pane rather than typing into a record.") + queryHint;
  // Is this still the element the person approved? A run that resumes after an
  // approval starts with nothing described, so the approved name comes from the
  // approval itself, and the element is described again: the transaction ledger
  // and dropdown handling depend on knowing what it is.
  const sameElement = async (ref, approvedName) => {
    const key = String(ref);
    const before = described.get(key)?.name ?? (approvedName === key ? "" : approvedName);
    const now = await client.describe(id, key).catch(() => null);
    if (!now || (before !== undefined && norm(now.name) !== norm(before))) return false;
    described.set(key, now);
    return true;
  };
  const approvedField = (approval, i = 0) => approval?.payload?.preview?.fields?.[i]?.field;
  const subject = String(task?.input?.subject || "").trim();
  const supervised = task?.input?.supervised === true;
  // Booking-scoped authorisation (see liveAuth.js): covers this one run's
  // workflow steps so they need no click-by-click approval.
  const authorised = liveAuthorization({ agent, store, task });
  const coversEdit = async (d, value) => {
    const auth = await authorised();
    if (!auth || !d) return { auth: null };
    const verdict = checkAuthorisedEdit(d, value, auth.policy, auth);
    return verdict ? { auth, refuse: verdict.refuse } : { auth, ok: true };
  };
  const refuseEdit = async (d, value) => {
    if (!d || isFreeField(d, policy.freeFields)) return null;
    const c = await coversEdit(d, value);
    return c.refuse || null;
  };

  // ── Credential leases (the harness holds the employee's own login for the whole task; asking again only renews it) ──
  const lease = async (name) => {
    if (!store.leaseCredential || name === dmsLoginCredential(agent)) return null; // its own login is held by the runner for the whole task
    try {
      const r = await store.leaseCredential(name, agent.id, task?.id || null);
      return r.granted ? null : `Another AI employee is signed in with "${name}" right now. Two sessions on one login are not allowed: wait (try again later) and do not sign in.`;
    } catch (err) {
      return `Could not reserve the login "${name}" (${clip(String(err.message || err), 200)}), so it was not used.`;
    }
  };
  const signIn = async (name) => {
    const held = await lease(name);
    if (held) throw Object.assign(new Error(held), { status: 423 });
    let cred;
    try { cred = await store.credentialForAgent(name, agent.id); } catch { throw new Error(`Credential "${name}" is not available. Ask a person to save it under AI OS → Browser & Credentials.`); }
    if (!cred.username || !cred.secret) throw new Error(`Credential "${name}" is incomplete.`);
    return client.act(id, { action: "login", username: cred.username, password: cred.secret, label: name, secretHosts: cred.allowed_hosts });
  };

  // ── Frozen-page recovery ──
  // close → reopen the start page; still frozen → clear the profile, reopen and
  // sign in again from the vault. Steps that were mid-way become "unknown" in
  // the ledger: they are never retried until a person checks them.
  let busyStreak = 0;
  const isBusy = (snap) => (snap?.busyFrames || []).includes(0);
  const recover = async (why) => {
    const steps = [];
    let unknown = [];
    if (store.txnMarkUnknown) unknown = await store.txnMarkUnknown(agent.id, `browser recovery: ${why}`).catch(() => []);
    const start = policy.startUrl || undefined;
    const fresh = async () => {
      await client.open(id, { url: start, allowedHosts: policy.allowedHosts });
      return client.snapshot(id);
    };
    let ok = false;
    try {
      await client.close(id).catch(() => {});
      steps.push("closed the frozen window");
      let snap = await fresh();
      // Closing signs a DMS session out, so the employee is signed in again.
      if (managedDms(agent) && store.credentialForAgent && !isBusy(snap)) { await signIn(policy.loginCredential); steps.push("signed in again"); snap = await client.snapshot(id); }
      ok = !isBusy(snap);
    } catch { ok = false; }
    if (!ok) {
      try {
        await client.reset(id);
        steps.push("cleared the browser profile (this signs out)");
        const snap = await fresh();
        ok = !isBusy(snap);
        if (ok && policy.loginCredential && store.credentialForAgent) {
          try { const r = await signIn(policy.loginCredential); steps.push(`signed in again with "${policy.loginCredential}"${r.note ? ` (${r.note})` : ""}`); } catch (err) { steps.push(`could not sign in again: ${err.message}`); }
        }
      } catch (err) { steps.push(`reset failed: ${err.message}`); ok = false; }
    }
    busyStreak = 0;
    if (!ok) await browserAlert(`the page froze (${why}) and could not be recovered`);
    await store.log?.({ actor_type: "agent", actor_agent: agent.id, action: ok ? "browser.recovered" : "browser.recovery_failed", entity_type: "task", entity_id: task?.id || agent.id, summary: clip(`${agent.name} browser recovery (${why}): ${steps.join("; ")}`, 480) });
    const warn = `IMPORTANT: do not redo any saving or transactional step that was in progress. First check in the application whether it took effect.${unknown.length ? ` These steps were in progress and are now marked "unknown" (blocked until a person checks them): ${unknown.map((u) => `${u.kind} for ${u.subject}`).join(", ")}.` : ""}`;
    return ok
      ? { content: `The page was frozen (${why}), so the browser was recovered: ${steps.join("; ")}. ${warn} Take a browser_snapshot to continue.` }
      : { content: `The page was frozen (${why}) and recovery did not work (${steps.join("; ")}). Stop here and report it; a person needs to look at the browser. ${warn}`, is_error: true };
  };
  const noteBusy = async (snap, why) => {
    busyStreak = isBusy(snap) ? busyStreak + 1 : 0;
    if (busyStreak >= 2 && policy.autoRecover) return recover(why);
    return null;
  };

  const tools = [
    {
      name: "browser_open",
      description: `Open your own persistent browser (it keeps you signed in between tasks). Optionally go to a URL. You may only open: ${policy.allowedHosts.join(", ")}.`,
      input_schema: { type: "object", additionalProperties: false, properties: { url: { type: "string" } } },
      operation: op,
      execute: async ({ url }) => {
        const target = url || policy.startUrl || undefined;
        try {
          // The system owns the session (dmsLogin.js): it goes on with this employee's next task or signs out with proof.
          if (task && managedDms(agent) && /SWECmd=Logoff/i.test(String(url || ""))) {
            return { content: "Done: AI OS signs this DMS session out itself after your task and checks it. For your report this counts as signed out (SIGNED_OUT: yes). Do nothing more in the browser." };
          }
          if (target && client.status) {
            const st = await client.status(id).catch(() => null);
            // A browser host that knows the DMS session decides itself, and never keeps a Session Warning page.
            if (st?.open && st.signedIn === undefined && st.controller !== "human" && reuseSignedInPage(st.url, target, policy.startUrl)) {
              busyStreak = 0;
              return { content: after({ ...st, note: "Your browser is still signed in to the DMS from your previous task, so the start page was not reloaded (reloading it opens a second Siebel session and Siebel shows a Session Warning). Continue from this page: take a browser_snapshot and use the site map, the screen tabs or search to reach what you need." }) };
            }
          }
          const r = await client.open(id, { url: target, allowedHosts: policy.allowedHosts });
          busyStreak = 0;
          return { content: after(r) };
        } catch (err) {
          if (err.status === 409) return { content: busy(err), is_error: true };
          if (/timeout|timed out|aborted/i.test(String(err.message || err.name)) && policy.autoRecover) {
            busyStreak += 1;
            if (busyStreak >= 2) return recover("the page did not load twice");
          }
          return { content: busy(err), is_error: true };
        }
      },
    },
    {
      name: "browser_snapshot",
      description: `Read the current page: URL, title, any dialogs, the clickable/editable elements with ${isSelfHosted(agent) ? "their ref in brackets in front (textbox and combobox entries are the input fields)" : "refs like [0-12]"}, and the visible text. Refs change when the page changes.`,
      input_schema: { type: "object", additionalProperties: false, properties: {} },
      operation: op,
      execute: () => run(async () => {
        await client.open(id, { allowedHosts: policy.allowedHosts });
        const snap = await client.snapshot(id, { full: isSelfHosted(agent) });
        pageRead = snap;
        noteRows(snap);
        const recovered = await noteBusy(snap, "the page stayed busy for two snapshots");
        return recovered || { content: formatSnapshot(isSelfHosted(agent) ? ownerNote(moreRows(plainFields(moreToRead && listRows(snap, "Service Requests").length ? shortList(snap, knownSrs, srMade) : snap))) : snap, textLimit(agent), factsText(snap, task)) };
      }),
    },
    {
      name: "browser_click",
      description: `Click an element by ref from browser_snapshot. Set accept_dialog only when you mean to confirm the "OK/Cancel" question the click raises (plain alerts are always OK'd).${policy.denyTexts.length ? ` Never allowed: ${policy.denyTexts.join(", ")}.` : ""}${policy.approveTexts.length ? ` Needs a person's approval first: ${policy.approveTexts.join(", ")}.` : ""}`,
      input_schema: { type: "object", additionalProperties: false, properties: { ref: { type: "string" }, double: { type: "boolean" }, accept_dialog: { type: "boolean" } }, required: ["ref"] },
      operation: op,
      async validate({ ref }) {
        let d;
        try { d = await describeForPolicy(ref); } catch (err) { return busy(err); }
        const readOnly = task?.input?.read_only === true || task?.input?.read_only === "true";
        if (readOnly && /:New\b|:Submit\b|:Update\b|New Job Card/i.test(String(d.name || ""))) {
          return `Read-only task: clicking "${d.name}" is not allowed. Use list/search navigation only.`;
        }
        const denied = matchesText(d.name, policy.denyTexts);
        if (denied) return `Clicking "${d.name}" is not allowed for ${agent.name} (rule: never "${denied}"). Stop and report instead.`;
        const kind = txnKind(d.name, policy.txnActions);
        if (kind) {
          if (!supervised) return `"${d.name}" is a transactional step (${kind}). It runs only in a supervised task that a person created for one specific booking. Stop and report what should be done.`;
          if (!subject) return `"${d.name}" is a transactional step (${kind}) but this task names no subject (booking). Stop and report.`;
          if (!store.txnActive) return `"${d.name}" cannot be checked against the transaction ledger, so it was not done.`;
          const live = await store.txnActive(subject, kind).catch(() => ({ status: "unavailable" }));
          if (live && refusals.has(kind)) return refusedText(kind);
          if (live) return recovery
            ? `A ${kind} step for ${subject} is already recorded (${live.status}). Never create a second one. If the screen shows the earlier click created nothing (auto-cancelled +, an alert, SBL-EXL-00151, not in the list), record that with booking_progress "not_created" and then try once more; otherwise continue with the existing one.`
            : kind === "service_request" && /^(pv|ev)-jc:\d+$/.test(subject)
              ? `"${d.name}" was already used for this car. Call job_card_draft_check: it searches the DMS and either names the SR to go on with, or allows New once more.`
            : `A ${kind} step for ${subject} is already recorded (${live.status}). It must never be repeated: check it in the application, and ask a person to clear the ledger entry only if it truly has to be redone.`;
          const unsure = await uncertainTxn(kind);
          if (unsure) return unsure;
          if (kind === "service_request" && unreadRows() && (isSelfHosted(agent) || (isJobCardTask(task) && await held(d.name, `only ${rowsRead.size} rows of the search result were read`)))) return unreadRows();
          if (kind === "job_card" && isJobCardTask(task)) {
            // Asked of the page as it is at this moment, not of the page the AI remembers.
            const now = (await client.act(id, { action: "siebel", step: "read", all: true, allowedHosts: policy.allowedHosts }).catch(() => null))?.data;
            const block = now?.all && jobCardBlock(now.all, now.view, task);
            if (block && (isSelfHosted(agent) || await held(d.name, block))) return `Nothing was clicked, and the button is not used up: ${block}. Take a browser_snapshot, select the Accident service request of this task's car and go on with your instructions.`;
          }
          if (kind === "job_card" && isSelfHosted(agent)) return checkFirst(d.name);
        }
        return null;
      },
      async needsApproval({ ref }) {
        const d = described.get(String(ref));
        if (!d) return policy.editApproval || policy.approveTexts.length > 0;
        return !!(matchesText(d.name, policy.approveTexts) || txnKind(d.name, policy.txnActions) || (d.toggle && editNeedsApproval(d, policy)));
      },
      // Within an authorised booking run: the workflow's buttons, its ledgered
      // steps and ticking boxes (not protected fields) need no extra approval.
      async authorize({ ref }) {
        const d = described.get(String(ref));
        const auth = d ? await authorised() : null;
        if (!auth) return null;
        if (matchesText(d.name, policy.approveTexts) && !matchesText(d.name, auth.policy.texts) && !txnKind(d.name, policy.txnActions)) return null;
        if (d.toggle && editNeedsApproval(d, policy)) {
          const c = await coversEdit(d, "");
          if (!c.ok) return null;
        }
        return auth;
      },
      readOnlyHint: "Opening records and lists is fine; saving, creating or ticking boxes is not.",
      activity: ({ ref, accept_dialog }) => `click ${label(ref)}${accept_dialog ? " (confirm dialog)" : ""}`,
      summarize: ({ ref, accept_dialog }) => {
        const d = described.get(String(ref));
        const kind = d && txnKind(d.name, policy.txnActions);
        return `${agent.name} wants to click ${d ? `${d.tag} "${d.name}"` : `element ${ref}`} in its browser${accept_dialog ? " and confirm the dialog it raises" : ""}.${kind ? ` This is a ${kind.replace(/_/g, " ")} step for ${subject}; it is recorded and can run only once.` : ""}`;
      },
      approvalPayload: ({ ref }) => {
        const d = described.get(String(ref)) || null;
        const kind = d && txnKind(d.name, policy.txnActions);
        return { preview: { kind: "browser_click", element: d, ...(kind ? { transaction: { kind, subject } } : {}) } };
      },
      execute: ({ ref, double, accept_dialog }, { approval, authorization } = {}) => run(async () => {
        // The page may have changed while waiting: click only the same element.
        if (approval && !(await sameElement(ref, approval.payload?.preview?.element?.name))) return { content: "The page changed while waiting for approval, so nothing was clicked. Take a snapshot and ask again.", is_error: true };
        const d = described.get(String(ref));
        const kind = d && txnKind(d.name, policy.txnActions);
        let entry = null;
        const startDetail = { element: d?.name, ...(authorization ? { authorised_by: authorization.source, authorisation_task: authorization.taskId } : {}) };
        if (kind) {
          if (!approval && !authorization) return { content: "Transactional steps run only after a person approves them.", is_error: true };
          const unsure = await uncertainTxn(kind);
          if (unsure) return { content: `${unsure} Nothing was clicked.`, is_error: true };
          entry = await store.txnStart({ agent_id: agent.id, task_id: task?.id || null, approval_id: approval?.id || null, subject, kind, detail: startDetail });
          if (!entry) return { content: `A ${kind} step for ${subject} is already recorded. Nothing was clicked; never repeat it.`, is_error: true };
        }
        const dialogTexts = dialogTextsFor(d?.name, policy.acceptDialogs);
        let r;
        try {
          noteClick(task?.id, d);
          if (/:Go$/.test(d?.name || "")) forgetRows();
          if (kind === "service_request") srMade = true;
          if (kind || /(:New\b|:Submit\b|:Update\b|New Job Card)/i.test(d?.name || "")) noteEdit(task?.id);
          r = await client.act(id, { action: "click", ref: String(ref), double: !!double, acceptDialog: !!accept_dialog, ...(dialogTexts.length ? { dialogTexts } : {}), allowedHosts: policy.allowedHosts });
        } catch (err) {
          if (entry) await store.txnFinish(entry.id, "unknown", { ...startDetail, error: String(err.message || err).slice(0, 300) }).catch(() => {});
          throw err;
        }
        if (entry) await store.txnFinish(entry.id, "done", { ...startDetail, url: r.url, title: r.title, dialogs: r.dialogs || [] }).catch(() => {});
        if (entry && recovery && store.bookingStep) await store.bookingStep(agent.id, subject, task?.id || null, kind, { status: "clicked", clicked: true }).catch(() => {});
        const refused = entry && isSelfHosted(agent) && (r.dialogs || []).find((x) => x.type === "alert" && /SBL-[A-Z]{3}-\d+/.test(x.message))?.message;
        if (refused) { refusals.set(kind, clip(String(refused).replace(/\s+/g, " "), 400)); return { content: `${after(r)}\n${refusedText(kind)}` }; }
        return { content: `${after(r)}${entry ? `\nRecorded: ${kind} for ${subject}. It will not be allowed again.${recovery ? " Read the number it shows and record it with booking_progress." : ""}` : ""}` };
      }),
    },
    {
      name: "browser_type",
      description: `Replace the text in an input by ref (not for passwords: use browser_fill_credential).${queryHint}`,
      input_schema: { type: "object", additionalProperties: false, properties: { ref: { type: "string" }, text: { type: "string" } }, required: ["ref", "text"] },
      operation: op,
      validate: async ({ ref, text }) => {
        try { const d = await describeForPolicy(ref); if (d.password) return "That is a password field: use browser_fill_credential."; return await refuseEdit(d, text); } catch (err) { described.delete(String(ref)); if (policy.editApproval) return busy(err); }
        return null;
      },
      async needsApproval({ ref }) { const d = described.get(String(ref)); return editNeedsApproval(d, policy) && !isQueryField(d, policy); },
      async authorize({ ref, text }) { const c = await coversEdit(described.get(String(ref)), text); return c.ok ? c.auth : null; },
      readOnlyHint: searchHint,
      activity: ({ ref, text }) => `type ${shown(text)} into ${label(ref)}${isQueryField(described.get(String(ref)), policy) ? " (search mode)" : ""}`,
      summarize: ({ ref, text }) => {
        const d = described.get(String(ref));
        const why = d && isFreeField({ name: d.name }, policy.queryFields) && d.query?.ok !== true ? ` Search mode was not confirmed: ${d.query?.reason || "the browser host did not check it"}.` : "";
        return `${agent.name} wants to type ${shown(text, 200)} into the record field ${fieldName(ref)}. The application may save this change as soon as the page moves on.${why}`;
      },
      approvalPayload: ({ ref, text }) => ({ preview: { kind: "field_edit", fields: [{ field: described.get(String(ref))?.name || ref, value: String(text) }] } }),
      execute: ({ ref, text }, { approval, authorization } = {}) => run(async () => {
        if (approval && !(await sameElement(ref, approvedField(approval)))) return { content: "The page changed while waiting for approval, so nothing was typed. Take a snapshot and ask again.", is_error: true };
        const d = described.get(String(ref));
        // Allowed only because the form is in search mode: the host checks again.
        const requireQueryMode = !approval && !authorization && editNeedsApproval(d, policy) && isQueryField(d, policy);
        if (d?.query?.ok !== true) noteTyped(task?.id);
        return { content: after(await client.act(id, { action: "fill", ref: String(ref), text: String(text).slice(0, 2000), ...(requireQueryMode ? { requireQueryMode: true } : {}) })) };
      }),
    },
    {
      name: "browser_fill_fields",
      description: "Fill several fields of one form in one step (one approval for the whole form, with a preview of every value). Each field: ref and text (or the option's visible text for a dropdown). Not for passwords.",
      input_schema: {
        type: "object", additionalProperties: false,
        properties: {
          fields: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", additionalProperties: false, properties: { ref: { type: "string" }, text: { type: "string" } }, required: ["ref", "text"] } },
          purpose: { type: "string" },
        },
        required: ["fields", "purpose"],
      },
      operation: op,
      async validate({ fields }) {
        for (const f of fields || []) {
          let d;
          try { d = await describeForPolicy(f.ref); } catch (err) { return busy(err); }
          if (d.password) return `${f.ref} is a password field: use browser_fill_credential.`;
          if (String(f.text).length > 2000) return "A value is too long (max 2000 characters).";
          const refused = await refuseEdit(d, f.text);
          if (refused) return refused;
        }
        return null;
      },
      async needsApproval({ fields }) { return (fields || []).some((f) => editNeedsApproval(described.get(String(f.ref)), policy)); },
      async authorize({ fields }) {
        let auth = null;
        for (const f of fields || []) {
          const d = described.get(String(f.ref));
          if (isFreeField(d, policy.freeFields)) continue;
          const c = await coversEdit(d, f.text);
          if (!c.ok) return null;
          auth = c.auth;
        }
        return auth || (await authorised());
      },
      readOnlyHint: searchHint,
      activity: ({ fields }) => `fill ${(fields || []).length} field(s): ${(fields || []).map((f) => `${label(f.ref)}=${shown(f.text, 30)}`).join(", ")}`,
      summarize: ({ fields, purpose }) => `${agent.name} wants to fill ${(fields || []).length} field(s) (${clip(String(purpose || ""), 200)}):\n${(fields || []).map((f) => `• ${fieldName(f.ref)} = ${shown(f.text, 120)}`).join("\n")}\nThe application may save these changes as soon as the page moves on.`,
      approvalPayload: ({ fields, purpose }) => ({ preview: { kind: "field_edit", purpose: String(purpose || ""), fields: (fields || []).map((f) => ({ field: described.get(String(f.ref))?.name || f.ref, value: String(f.text) })) } }),
      execute: ({ fields }, { approval } = {}) => run(async () => {
        if (approval) {
          for (const [i, f] of fields.entries()) if (!(await sameElement(f.ref, approvedField(approval, i)))) return { content: `The page changed while waiting for approval (${f.ref} is no longer the same field), so nothing was filled. Take a snapshot and ask again.`, is_error: true };
        }
        noteTyped(task?.id);
        let r;
        for (const f of fields) {
          const d = described.get(String(f.ref)) || await describeForPolicy(f.ref);
          r = await client.act(id, d?.tag === "select" ? { action: "select", ref: String(f.ref), value: String(f.text) } : { action: "fill", ref: String(f.ref), text: String(f.text) });
        }
        return { content: `Filled ${fields.length} field(s). ${after(r)}` };
      }),
    },
    {
      name: "browser_press",
      description: `Press a key in the focused element, e.g. Enter, Tab, Escape, Control+s.${policy.approveKeys.length ? ` Needs a person's approval first: ${policy.approveKeys.join(", ")}.` : ""}`,
      input_schema: { type: "object", additionalProperties: false, properties: { key: { type: "string" }, accept_dialog: { type: "boolean" } }, required: ["key"] },
      operation: op,
      activity: ({ key }) => `press ${key}`,
      async needsApproval({ key }) { return keyNeedsApproval(key, policy.approveKeys); },
      async authorize({ key }) { const auth = await authorised(); return auth && keyNeedsApproval(key, auth.policy.keys) ? auth : null; },
      summarize: ({ key, accept_dialog }) => `${agent.name} wants to press ${key} in its browser (this can save or submit the open record)${accept_dialog ? " and confirm the dialog it raises" : ""}.`,
      approvalPayload: ({ key }) => ({ preview: { kind: "browser_press", key } }),
      execute: ({ key, accept_dialog }) => run(async () => {
        if (/^enter$/i.test(String(key))) forgetRows(); // a new search
        return { content: after(await client.act(id, { action: "press", key: String(key), acceptDialog: !!accept_dialog })) };
      }),
    },
    {
      name: "browser_siebel_lov",
      description: "Choose a value in a Siebel LOV field (Service Type, Mode, Pickup & Drop, etc.) by opening the pick list and selecting a row. Use this instead of typing + Tab for those fields (typing alone often shows \"No search results\").",
      input_schema: { type: "object", additionalProperties: false, properties: { ref: { type: "string" }, value: { type: "string" } }, required: ["ref", "value"] },
      operation: op,
      validate: async ({ ref, value }) => {
        try { const d = await describeForPolicy(ref); return await refuseEdit(d, value); } catch (err) { described.delete(String(ref)); if (policy.editApproval) return busy(err); }
        return null;
      },
      async needsApproval({ ref }) { return editNeedsApproval(described.get(String(ref)), policy); },
      async authorize({ ref, value }) { const c = await coversEdit(described.get(String(ref)), value); return c.ok ? c.auth : null; },
      readOnlyHint: searchHint,
      activity: ({ ref, value }) => `LOV pick ${shown(value)} in ${label(ref)}`,
      summarize: ({ ref, value }) => `${agent.name} wants to choose ${shown(value, 120)} in the Siebel LOV field ${fieldName(ref)} via the pick list.`,
      approvalPayload: ({ ref, value }) => ({ preview: { kind: "field_edit", fields: [{ field: described.get(String(ref))?.name || ref, value: String(value) }] } }),
      execute: ({ ref, value }, { approval } = {}) => run(async () => {
        if (approval && !(await sameElement(ref, approvedField(approval)))) return { content: "The page changed while waiting for approval, so nothing was chosen. Take a new snapshot and ask again.", is_error: true };
        noteTyped(task?.id);
        return { content: after(await client.act(id, { action: "lov_pick", ref: String(ref), value: String(value).slice(0, 120) })) };
      }),
    },
    {
      name: "browser_select",
      description: "Choose an option (by its visible text) in a dropdown by ref.",
      input_schema: { type: "object", additionalProperties: false, properties: { ref: { type: "string" }, value: { type: "string" } }, required: ["ref", "value"] },
      operation: op,
      validate: async ({ ref, value }) => {
        try { const d = await describeForPolicy(ref); return await refuseEdit(d, value); } catch (err) { described.delete(String(ref)); if (policy.editApproval) return busy(err); }
        return null;
      },
      async needsApproval({ ref }) { return editNeedsApproval(described.get(String(ref)), policy); },
      async authorize({ ref, value }) { const c = await coversEdit(described.get(String(ref)), value); return c.ok ? c.auth : null; },
      readOnlyHint: searchHint,
      activity: ({ ref, value }) => `select ${shown(value)} in ${label(ref)}`,
      summarize: ({ ref, value }) => `${agent.name} wants to choose ${shown(value, 120)} in the record field ${fieldName(ref)}. The application may save this change as soon as the page moves on.`,
      approvalPayload: ({ ref, value }) => ({ preview: { kind: "field_edit", fields: [{ field: described.get(String(ref))?.name || ref, value: String(value) }] } }),
      execute: ({ ref, value }, { approval } = {}) => run(async () => {
        if (approval && !(await sameElement(ref, approvedField(approval)))) return { content: "The page changed while waiting for approval, so nothing was chosen. Take a snapshot and ask again.", is_error: true };
        return { content: after(await client.act(id, { action: "select", ref: String(ref), value: String(value) })) };
      }),
    },
    {
      name: "browser_scroll",
      description: "Scroll the page up or down.",
      input_schema: { type: "object", additionalProperties: false, properties: { direction: { type: "string", enum: ["up", "down"] } }, required: ["direction"] },
      operation: op,
      activity: ({ direction }) => `scroll ${direction}`,
      execute: ({ direction }) => run(async () => ({ content: after(await client.act(id, { action: "scroll", dy: direction === "up" ? -600 : 600 })) })),
    },
    {
      name: "browser_wait",
      description: "Wait for the page (or a person who has taken control) for up to 15 seconds.",
      input_schema: { type: "object", additionalProperties: false, properties: { seconds: { type: "number" } }, required: ["seconds"] },
      operation: op,
      execute: ({ seconds }) => run(async () => {
        const ms = Math.max(1, Math.min(15, Number(seconds) || 2)) * 1000;
        const st = await client.status(id).catch(() => ({}));
        if (st.controller === "human") { await new Promise((r) => setTimeout(r, ms)); return { content: "A person still controls the browser." }; }
        return { content: after(await client.act(id, { action: "wait", ms })) };
      }),
    },
    {
      name: "browser_back",
      description: "Go back to the previous page.",
      input_schema: { type: "object", additionalProperties: false, properties: {} },
      operation: op,
      execute: () => run(async () => ({ content: after(await client.act(id, { action: "back" })) })),
    },
    {
      name: "browser_switch_page",
      description: "Switch to another open page/tab of your browser by index (0 = first).",
      input_schema: { type: "object", additionalProperties: false, properties: { index: { type: "number" } }, required: ["index"] },
      operation: op,
      execute: ({ index }) => run(async () => ({ content: after(await client.act(id, { action: "switch_page", index: Number(index) })) })),
    },
  ];

  tools.push({
    name: "browser_save_screenshot",
    description: "Save a private screenshot of the current page (e.g. the payment receipt with its receipt number) to your file store, for the booking report. Never on a sign-in or password page.",
    input_schema: { type: "object", additionalProperties: false, properties: { label: { type: "string" } }, required: ["label"] },
    operation: op,
    activity: ({ label: l }) => `save a private screenshot (${clip(String(l || ""), 40)})`,
    execute: ({ label: l }) => run(async () => {
      const snap = await client.snapshot(id);
      if (sensitiveScreen(snap)) return { content: "This page has a password or OTP entry field, so no screenshot was taken.", is_error: true };
      const storage = store.client?.storage;
      if (!storage) return { content: "The private file store is not available here.", is_error: true };
      const img = await client.screenshot(id);
      const safe = (v) => String(v || "").replace(/[^\w.-]+/g, "_").slice(0, 60) || "page";
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const path = `${id}/receipts/${stamp}_${safe(subject || task?.id)}_${safe(l)}.jpg`;
      const { error } = await storage.from("ai-os-agent-files").upload(path, img, { contentType: "image/jpeg", upsert: false });
      if (error) return { content: `Could not save the screenshot: ${error.message}`, is_error: true };
      await store.log?.({ actor_type: "agent", actor_agent: agent.id, action: "browser.screenshot_saved", entity_type: "task", entity_id: task?.id || agent.id, summary: clip(`${agent.name} saved a private screenshot (${l}) for ${subject || "this task"}: ${path}`, 480) });
      return { content: `Saved privately: ${path}` };
    }),
  });
  tools.push({
    name: "browser_recover",
    description: "Recover a frozen or stuck browser: closes the window and reopens the start page; if it is still frozen, clears the profile and signs in again from the vault. Use when snapshots keep saying the page is busy. Afterwards, never redo a saving step without first checking whether it took effect.",
    input_schema: { type: "object", additionalProperties: false, properties: { reason: { type: "string" } }, required: ["reason"] },
    operation: op,
    activity: ({ reason }) => `recover the browser (${clip(String(reason || ""), 80)})`,
    execute: ({ reason }) => recover(clip(String(reason || "asked by the agent"), 120)).catch((err) => ({ content: busy(err), is_error: true })),
  });

  if (policy.credentials.length && store.credentialForAgent) {
    if (policy.loginCredential) {
      tools.push({
        name: "browser_login",
        description: `Sign in on the current page with the saved login "${policy.loginCredential}" (user name and password are filled from the vault; you never see them) and submit. If an OTP is asked for, stop and ask a person.`,
        input_schema: { type: "object", additionalProperties: false, properties: {} },
        operation: op,
        activity: () => `sign in with the saved login "${policy.loginCredential}" (values hidden)`,
        execute: () => run(async () => {
          try { const r = await signIn(policy.loginCredential); return { content: after(r) }; } catch (err) {
            if (managedDms(agent) && /No sign-in form/i.test(err.message)) return { content: "You are already signed in: the system did it before you started. Take a browser_snapshot and go on." };
            throw err;
          }
        }),
      });
    }
    tools.push({
      name: "browser_fill_credential",
      description: `Fill a saved credential's user name or password into a field by ref. You never see the value. Available: ${policy.credentials.join(", ")}.`,
      input_schema: { type: "object", additionalProperties: false, properties: { ref: { type: "string" }, credential: { type: "string", enum: policy.credentials }, field: { type: "string", enum: ["username", "password"] } }, required: ["ref", "credential", "field"] },
      operation: op,
      activity: ({ credential, field }) => `fill the saved ${field === "password" ? "password" : "user name"} of "${credential}" (value hidden)`,
      execute: ({ ref, credential, field }) => run(async () => {
        if (!policy.credentials.includes(credential)) return { content: "That credential is not available to you.", is_error: true };
        const held = await lease(credential);
        if (held) return { content: held, is_error: true };
        let cred;
        try { cred = await store.credentialForAgent(credential, agent.id); } catch { return { content: `Credential "${credential}" is not available. Ask a person to save it under AI OS → Browser & Credentials.`, is_error: true }; }
        const value = field === "username" ? cred.username : cred.secret;
        if (!value) return { content: `Credential "${credential}" has no ${field} saved.`, is_error: true };
        const r = await client.act(id, { action: "fill_secret", ref: String(ref), value, field, label: credential, secretHosts: cred.allowed_hosts });
        return { content: `Filled the ${field} of "${credential}". ${r.note || ""}`.trim() };
      }),
    });
  }
  return tools;
}
