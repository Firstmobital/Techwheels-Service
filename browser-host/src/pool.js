// One persistent, isolated Chromium profile per AI employee.
// - Each session has its own user-data directory (cookies, local storage),
//   its own browser process, and a navigation allow-list.
// - Session cookies are also written to state.json after every action, so a
//   crash or restart resumes the signed-in session (recovery).
// - A person can take control: agent actions are refused until they hand back.
import fs from "node:fs/promises";
import path from "node:path";
import { snapshotFrame, describeRef, describePoint, queryModeRef, hasOption, chooseOption, setToggle } from "./snapshot.js";
import { idle, siebelStep } from "./siebel.js";
import { invoiceStep } from "./invoice.js";
import { isLogoff, isStart, looksSignedIn, pageState, siebelApp, signOut } from "./session.js";

export const VIEWPORT = { width: 1366, height: 820 };
const KEY_RE = /^(?:(?:Control|Shift|Alt|Meta)\+)*(?:[A-Za-z0-9]|F\d{1,2}|Enter|Tab|Escape|Backspace|Delete|Home|End|PageUp|PageDown|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Space)$/;
const ID_RE = /^[a-z0-9-]{1,64}$/;
const TIMED_OUT = Symbol("timed out");
function withTimeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((resolve) => { t = setTimeout(() => resolve(TIMED_OUT), ms); })]).finally(() => clearTimeout(t));
}

export function hostAllowed(url, hosts) {
  if (!hosts || !hosts.length) return true;
  let h;
  try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) return u.protocol === "about:" || u.protocol === "data:" || u.protocol === "blob:"; h = u.hostname.toLowerCase(); } catch { return false; }
  return hosts.some((p) => (p.startsWith("*.") ? h.endsWith(p.slice(1)) : h === p));
}

// Private, loopback, link-local (cloud metadata) and internal names: no request
// from a page may reach them unless the host is explicitly allowed.
export function isInternalHost(url) {
  let h;
  try { h = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch { return false; }
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local") || !h.includes(".") && !h.includes(":")) return true;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h)) return true;
  if (h.includes(":") && (h === "::1" || /^f[cd]|^fe80/.test(h))) return true;
  return false;
}

export class BrowserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Questions a click may raise and have accepted, compared without case or
// spacing. Too short a text would match almost anything, so it is ignored.
const dialogKey = (t) => String(t || "").toLowerCase().replace(/\s+/g, " ").trim();
function allowDialogs(s, texts) {
  s.dialogTexts = (Array.isArray(texts) ? texts : []).map(dialogKey).filter((t) => t.length >= 12).slice(0, 10);
  s.dialogTextsUntil = s.dialogTexts.length ? Date.now() + 30_000 : 0;
}

export class BrowserPool {
  constructor({ chromium, dataDir, maxSessions = 3, idleMs = 60 * 60_000, launchArgs = [], headless = true, executablePath, frameTimeoutMs = 20_000, signOutOptions = {}, busyMs = 3 * 60_000 }) {
    this.busyMs = busyMs;
    this.signOutOptions = signOutOptions;
    this.frameTimeoutMs = frameTimeoutMs;
    this.chromium = chromium;
    this.dataDir = dataDir;
    this.maxSessions = maxSessions;
    this.idleMs = idleMs;
    this.launchArgs = launchArgs;
    this.headless = headless;
    this.executablePath = executablePath || undefined;
    this.sessions = new Map();
    this.opening = new Map();
  }

  dir(id) {
    if (!ID_RE.test(id)) throw new BrowserError("invalid session id");
    return path.join(this.dataDir, id);
  }

  async readState(id) {
    try { return JSON.parse(await fs.readFile(path.join(this.dir(id), "tw-state.json"), "utf8")); } catch { return {}; }
  }

  async writeState(id, s) {
    try {
      const state = await s.ctx.storageState();
      const body = JSON.stringify({ cookies: state.cookies, lastUrl: s.page && !s.page.isClosed() ? s.page.url() : s.lastUrl, app: s.app || "", signedIn: !!s.signedIn, allowedHosts: s.allowedHosts, savedAt: new Date().toISOString() });
      const f = path.join(this.dir(id), "tw-state.json");
      await fs.writeFile(`${f}.tmp`, body, { mode: 0o600 });
      await fs.rename(`${f}.tmp`, f);
    } catch { /* context closing */ }
  }

  status(id) {
    const s = this.sessions.get(id);
    if (!s) return { id, open: false };
    const page = this.activePage(s);
    return { id, open: true, controller: s.controller, signedIn: !!s.signedIn, openedAt: new Date(s.openedAt).toISOString(), url: page?.url() || "", pages: s.ctx.pages().length, lastActive: new Date(s.last).toISOString(), dialogs: s.dialogs.slice(-5), allowedHosts: s.allowedHosts };
  }

  list() { return [...this.sessions.keys()].map((id) => this.status(id)); }

  activePage(s) {
    const pages = s.ctx.pages().filter((p) => !p.isClosed());
    if (s.page && !s.page.isClosed()) return s.page;
    s.page = pages[pages.length - 1] || null;
    return s.page;
  }

  watchPage(s, page) {
    // Save cookies and the current URL after every page load (debounced), so a
    // sign-in that completes through redirects after an action is still kept.
    page.on("load", () => {
      clearTimeout(s.saveTimer);
      s.saveTimer = setTimeout(() => { if (this.sessions.get(s.id) === s) this.writeState(s.id, s); }, 1500);
    });
    // Only the invoice step may take a file, and only while it waits for one; anything else is thrown away.
    page.on("download", async (d) => {
      try {
        if (s.keepDownload && !s.download) s.download = await fs.readFile(await d.path());
      } catch { /* the step reports that no file came */ } finally { await d.delete().catch(() => {}); }
    });
    page.on("dialog", async (d) => {
      const entry = { type: d.type(), message: String(d.message()).slice(0, 300), at: new Date().toISOString() };
      // Alerts only have OK. Confirms/prompts are accepted only when the caller
      // asked for it on the action that raised them; otherwise dismissed.
      // dialogTexts: questions this action may raise, by their wording. One Siebel
      // button can ask several in a row; anything not listed is still dismissed.
      const listed = d.type() === "confirm" && Date.now() < (s.dialogTextsUntil || 0) && (s.dialogTexts || []).some((t) => dialogKey(d.message()).includes(t));
      // "Leave this page?" while signing out: the sign-out must go through.
      const accept = d.type() === "alert" || s.acceptNextDialog || listed || (d.type() === "beforeunload" && s.signingOut);
      entry.action = accept ? "accepted" : "dismissed";
      s.dialogs.push(entry); if (s.dialogs.length > 20) s.dialogs.shift();
      s.acceptNextDialog = false;
      try { accept ? await d.accept() : await d.dismiss(); } catch { /* already handled */ }
    });
  }

  async ensure(id, { allowedHosts } = {}) {
    const existing = this.sessions.get(id);
    if (existing) {
      if (Array.isArray(allowedHosts) && allowedHosts.length) existing.allowedHosts = allowedHosts;
      existing.last = Date.now();
      return existing;
    }
    if (this.opening.has(id)) return this.opening.get(id);
    const p = this.#open(id, allowedHosts).finally(() => this.opening.delete(id));
    this.opening.set(id, p);
    return p;
  }

  async #open(id, allowedHosts) {
    if (this.sessions.size >= this.maxSessions) {
      // Free the least recently used session not under human control.
      // One that was used in the last minutes is in the middle of a task: it is never taken away.
      const victim = [...this.sessions.entries()].filter(([, s]) => s.controller !== "human" && Date.now() - s.last > this.busyMs).sort((a, b) => a[1].last - b[1].last)[0];
      if (!victim) throw new BrowserError("All browser sessions are busy; try again shortly.", 429);
      await this.close(victim[0]);
    }
    const dir = this.dir(id);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const saved = await this.readState(id);
    const ctx = await this.chromium.launchPersistentContext(dir, {
      headless: this.headless,
      executablePath: this.executablePath,
      viewport: VIEWPORT,
      locale: "en-IN",
      timezoneId: "Asia/Kolkata",
      acceptDownloads: true, // see the "download" handler: files are dropped unless a step waits for one
      args: ["--disable-dev-shm-usage", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--dns-prefetch-disable", ...this.launchArgs],
    });
    const s = { id, ctx, page: null, controller: "agent", openedAt: Date.now(), app: saved.app || "", signedIn: saved.signedIn ?? looksSignedIn(saved.lastUrl), last: Date.now(), dialogs: [], recording: [], acceptNextDialog: false, allowedHosts: allowedHosts?.length ? allowedHosts : saved.allowedHosts || [], lastUrl: saved.lastUrl || "" };
    // Recovery: session cookies are not kept by Chromium across restarts.
    const sessionCookies = (saved.cookies || []).filter((c) => c.expires === -1 || c.expires > Date.now() / 1000);
    if (sessionCookies.length) await ctx.addCookies(sessionCookies).catch(() => {});
    await ctx.route("**/*", (route) => {
      const req = route.request();
      if (/^https?:/.test(req.url()) && isInternalHost(req.url()) && !hostAllowed(req.url(), s.allowedHosts.length ? s.allowedHosts : ["\u0000"])) return route.abort("blockedbyclient");
      const top = req.isNavigationRequest() && !req.frame()?.parentFrame();
      if (top && !hostAllowed(req.url(), s.allowedHosts)) { s.blockedNav = req.url().slice(0, 200); return route.abort("blockedbyclient"); }
      return route.continue();
    });
    ctx.on("page", (page) => { this.watchPage(s, page); s.page = page; });
    ctx.on("close", () => { if (this.sessions.get(id) === s) this.sessions.delete(id); });
    for (const page of ctx.pages()) this.watchPage(s, page);
    s.page = ctx.pages()[0] || (await ctx.newPage());
    this.sessions.set(id, s);
    if (!s.app) s.app = siebelApp(s.lastUrl);
    if (s.app) {
      // Loading the last DMS page again would open a second session next to the one that was cut off (Session Warning).
      // The saved cookies still belong to that session, so it is ended here and the caller signs in fresh.
      if (s.signedIn && hostAllowed(s.app, s.allowedHosts)) {
        const out = await this.signOutSession(s);
        s.notice = `The browser was restarted. The earlier DMS session was ${out.ok ? "ended and the DMS is signed out" : `NOT confirmed as ended (${out.reason})`}. Unsaved work is gone: search the DMS for what already exists before you do anything else.`;
        await this.writeState(id, s);
      }
    } else if (s.lastUrl && /^https?:/.test(s.lastUrl) && hostAllowed(s.lastUrl, s.allowedHosts)) {
      await s.page.goto(s.lastUrl, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => {});
    }
    return s;
  }

  // Ends the DMS session of this browser. The signed-in mark goes away only when the sign-out was proven, so a failed
  // one is tried again by whoever opens this profile next.
  async signOutSession(s) {
    s.signingOut = true;
    try {
      const out = await signOut(s.ctx, this.activePage(s), s.app, this.signOutOptions).catch((err) => ({ ok: false, page: null, reason: String(err.message || err).split("\n")[0].slice(0, 160) }));
      if (out.page) s.page = out.page;
      if (out.ok) { s.signedIn = false; s.lastUrl = ""; }
      return out;
    } finally { s.signingOut = false; }
  }

  async close(id) {
    const s = this.sessions.get(id);
    if (!s) return;
    if (s.signedIn && s.app) await this.signOutSession(s);
    clearTimeout(s.saveTimer);
    await this.writeState(id, s);
    this.sessions.delete(id);
    await s.ctx.close().catch(() => {});
  }

  // Clears the profile (cookies, storage): a fresh, signed-out browser.
  async reset(id) {
    const s = this.sessions.get(id);
    if (s) {
      if (s.signedIn && s.app) await this.signOutSession(s); // clearing the cookies alone leaves the session open in the DMS
      this.sessions.delete(id);
      await s.ctx.close().catch(() => {});
    }
    await fs.rm(this.dir(id), { recursive: true, force: true });
  }

  async sweepIdle(now = Date.now()) {
    for (const [id, s] of this.sessions) {
      if (s.controller !== "human" && now - s.last > this.idleMs) await this.close(id);
    }
  }

  setController(id, controller) {
    const s = this.sessions.get(id);
    if (!s) throw new BrowserError("No open session", 404);
    s.controller = controller === "human" ? "human" : "agent";
    if (s.controller === "human") s.recording = [];
    return this.status(id);
  }

  frameFor(page, ref) {
    const m = /^(\d+)-(\d+)$/.exec(String(ref || ""));
    if (!m) throw new BrowserError("Invalid element ref; use a ref from browser_snapshot, like 0-12.");
    const frame = page.frames()[Number(m[1])];
    if (!frame) throw new BrowserError("That element is gone (the page changed). Take a new snapshot.");
    return frame;
  }

  // A page that was (re)loaded without a snapshot has no refs yet: tag it the
  // same way browser_snapshot would. A page that already has refs is left alone,
  // so stale refs are never silently re-mapped.
  async tagIfUntagged(page, frame) {
    const tagged = await frame.locator("[data-twref]").count().catch(() => 0);
    if (!tagged) await frame.evaluate(snapshotFrame, page.frames().indexOf(frame)).catch(() => {});
  }

  async locate(page, ref) {
    const frame = this.frameFor(page, ref);
    const loc = frame.locator(`[data-twref="${ref}"]`);
    if (!(await loc.count())) {
      await this.tagIfUntagged(page, frame);
      if (!(await loc.count())) throw new BrowserError("That element is gone (the page changed). Take a new snapshot.");
    }
    return { frame, loc: loc.first() };
  }

  async describe(id, ref) {
    const s = this.sessions.get(id);
    if (!s) throw new BrowserError("No open session", 404);
    const page = this.activePage(s);
    const frame = this.frameFor(page, ref);
    let d = await frame.evaluate(describeRef, ref);
    if (!d) { await this.tagIfUntagged(page, frame); d = await frame.evaluate(describeRef, ref); }
    if (!d) throw new BrowserError("That element is gone (the page changed). Take a new snapshot.");
    if (d.editable && !d.password) d.query = await frame.evaluate(queryModeRef, ref).catch(() => ({ ok: false, reason: "the form could not be checked" }));
    return d;
  }

  async snapshot(id) {
    const s = this.sessions.get(id);
    if (!s) throw new BrowserError("No open session", 404);
    const page = this.activePage(s);
    if (!page) throw new BrowserError("No page open", 404);
    await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
    const parts = [];
    const busy = [];
    const frames = page.frames();
    for (let i = 0; i < frames.length && i < 12; i++) {
      try {
        // A page still rendering a huge list can block evaluate for minutes:
        // give up on that frame and say so, instead of hanging the caller.
        const r = await withTimeout(frames[i].evaluate(snapshotFrame, i), this.frameTimeoutMs);
        if (r === TIMED_OUT) { busy.push(i); continue; }
        if (r.elements.length || r.text) parts.push({ frame: i, url: frames[i].url(), ...r });
      } catch { /* cross-origin or detached frame */ }
    }
    s.last = Date.now();
    // The title comes from the main frame: if that is busy, do not wait for it.
    const title = busy.includes(0) ? TIMED_OUT : await withTimeout(page.title().catch(() => ""), 5000);
    const busyNote = busy.length ? `The page is still busy (frame${busy.length > 1 ? "s" : ""} ${busy.join(", ")} did not respond within ${Math.round(this.frameTimeoutMs / 1000)}s). Wait, then snapshot again; if it stays busy, go back or open a narrower view (query by number instead of listing everything).` : "";
    const note = [s.notice, busyNote].filter(Boolean).join(" ") || undefined;
    s.notice = "";
    return { url: page.url(), title: title === TIMED_OUT ? "" : title, pages: s.ctx.pages().length, dialogs: s.dialogs.slice(-3), frames: parts, ...(note ? { note } : {}), ...(busy.length ? { busyFrames: busy } : {}) };
  }

  // actor: "agent" | "human". Agent actions are refused while a person controls the browser.
  async act(id, actor, body = {}) {
    const s = await this.ensure(id, { allowedHosts: body.allowedHosts });
    if (actor === "agent" && s.controller === "human") throw new BrowserError("A person has taken control of this browser. Wait until they hand it back.", 409);
    s.last = Date.now();
    let page = this.activePage(s);
    if (!page) page = s.page = await s.ctx.newPage();
    const a = body.action;
    const rec = (step) => { if (actor === "human" && s.controller === "human") { s.recording.push({ at: new Date().toISOString(), url: page.url(), ...step }); if (s.recording.length > 500) s.recording.shift(); } };
    const settle = () => page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
    let note = "";
    let data;
    switch (a) {
      case "siebel": {
        // Look-up steps in a Siebel application: reads only (see siebel.js).
        s.acceptNextDialog = false;
        allowDialogs(s, []);
        data = await siebelStep(page, body).catch((err) => { throw new BrowserError(err.message); });
        rec({ step: `Look up in Siebel: ${body.step}` });
        break;
      }
      case "siebel_invoice": {
        // Fixed steps that make one job card's invoice (see invoice.js). Questions of the DMS are dismissed.
        s.acceptNextDialog = false;
        allowDialogs(s, []);
        data = await invoiceStep(s, page, body).catch((err) => { throw new BrowserError(err.message); });
        rec({ step: `Invoice step: ${body.step}` });
        break;
      }
      case "goto": {
        const url = String(body.url || "");
        if (!/^https?:\/\//i.test(url)) throw new BrowserError("Only http(s) URLs can be opened.");
        if (!hostAllowed(url, s.allowedHosts)) throw new BrowserError(`This browser may only open: ${s.allowedHosts.join(", ")}`, 403);
        rec({ step: `Open ${url}` });
        if (isLogoff(url)) {
          s.app = siebelApp(url);
          const out = await this.signOutSession(s);
          page = this.activePage(s) || page;
          data = { signedOut: out.ok };
          if (!out.ok) { await this.writeState(id, s); throw new BrowserError(`The DMS sign-out could not be confirmed: ${out.reason}.`, 502); }
          note = "Signed out of the DMS (checked: it asks for a new sign-in).";
          break;
        }
        if (s.signedIn && isStart(url) && siebelApp(url).toLowerCase() === s.app.toLowerCase()) {
          if (await pageState(page) === "app") { note = "Already signed in to the DMS: the start page was not loaded again, because that opens a second session."; data = { signedIn: true }; break; }
          await this.signOutSession(s); // a warning or a broken page: end what is left, then start clean
          page = this.activePage(s) || page;
        }
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
        if (siebelApp(url)) s.app = siebelApp(url);
        break;
      }
      case "click": {
        s.acceptNextDialog = !!body.acceptDialog;
        allowDialogs(s, body.dialogTexts);
        if (body.ref) {
          const d = await this.describe(id, body.ref);
          const { loc } = await this.locate(page, body.ref);
          await loc.click({ timeout: 15_000, clickCount: body.double ? 2 : 1 });
          rec({ step: `Click ${d.tag} "${d.name}"` });
          note = `Clicked ${d.tag} "${d.name}".`;
        } else if (Number.isFinite(body.x) && Number.isFinite(body.y)) {
          const x = Math.max(0, Math.min(VIEWPORT.width, Number(body.x)));
          const y = Math.max(0, Math.min(VIEWPORT.height, Number(body.y)));
          const d = await page.evaluate(describePoint, [x, y]).catch(() => null);
          await page.mouse.click(x, y, { clickCount: body.double ? 2 : 1 });
          rec({ step: `Click ${d ? `${d.tag} "${d.name}"` : `at ${Math.round(x)},${Math.round(y)}`}` });
        } else throw new BrowserError("click needs a ref (or x and y)");
        await settle();
        break;
      }
      case "fill": {
        const d = await this.describe(id, body.ref);
        if (d.password) throw new BrowserError("Use browser_fill_credential for password fields.");
        // The caller relied on query mode instead of a person's approval: it
        // must still hold at the moment of typing.
        if (body.requireQueryMode && !d.query?.ok) throw new BrowserError(`Nothing was typed: this form is not in search mode (${d.query?.reason || "not confirmed"}). Take a new snapshot.`);
        const { frame, loc } = await this.locate(page, body.ref);
        if (["checkbox", "radio"].includes(d.type)) {
          const t = String(body.text ?? "").trim().toLowerCase();
          const on = ["yes", "true", "on", "1", "checked"].includes(t);
          if (!on && !["no", "false", "off", "0", "unchecked"].includes(t)) throw new BrowserError(`For "${d.name}" use "checked" or "unchecked".`);
          if (!on && d.type === "radio") throw new BrowserError(`"${d.name}" is one of several choices: pick the other one instead of clearing it.`);
          const r = await frame.evaluate(setToggle, [String(body.ref), on]);
          if (!r.ok) throw new BrowserError(r.reason);
          rec({ step: `${on ? "Tick" : "Untick"} "${d.name}"` });
          await settle();
          break;
        }
        await loc.fill(String(body.text ?? "").slice(0, 2000), { timeout: 15_000 });
        rec({ step: `Type "${String(body.text ?? "").slice(0, 200)}" into "${d.name}"` });
        break;
      }
      case "type": {
        // Types into the focused element (human takeover). Password fields are never recorded.
        const focused = await page.evaluate(() => { const el = document.activeElement; return el ? { password: el.type === "password", name: (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("name") || "").slice(0, 80) } : null; }).catch(() => null);
        await page.keyboard.type(String(body.text ?? "").slice(0, 2000), { delay: 15 });
        rec({ step: focused?.password ? `Type a password into "${focused.name}" (use a saved credential)` : `Type "${String(body.text ?? "").slice(0, 200)}"${focused?.name ? ` into "${focused.name}"` : ""}` });
        break;
      }
      case "press": {
        const key = String(body.key || "");
        if (!KEY_RE.test(key)) throw new BrowserError("Unsupported key");
        s.acceptNextDialog = !!body.acceptDialog;
        allowDialogs(s, []);
        await page.keyboard.press(key);
        rec({ step: `Press ${key}` });
        await settle();
        break;
      }
      case "select": {
        const d = await this.describe(id, body.ref);
        const { frame } = await this.locate(page, body.ref);
        const v = String(body.value ?? "");
        if (d.tag !== "select") throw new BrowserError("That element is not a dropdown.");
        await frame.waitForFunction(hasOption, [String(body.ref), v], { timeout: 8000 }).catch(() => {});
        const r = await frame.evaluate(chooseOption, [String(body.ref), v]);
        if (!r.ok) throw new BrowserError(`Nothing was chosen in "${d.name}". ${r.reason}${r.choices ? ` Choices${r.total > r.choices.length ? ` (${r.choices.length} of ${r.total})` : ""}: ${r.choices.join(" | ")}` : ""}`);
        await settle();
        rec({ step: `Choose "${v}" in "${d.name}"` });
        break;
      }
      case "lov_pick": {
        const d = await this.describe(id, body.ref);
        const value = String(body.value ?? "").trim().slice(0, 120);
        if (!value) throw new BrowserError("Say which LOV value to choose.");
        const { loc, frame } = await this.locate(page, body.ref);
        const esc = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pickMenu = () => page.locator(
          "li.ui-menu-item:visible, [role='option']:visible, .siebui-list-option:visible, .ui-autocomplete li:visible",
        ).filter({ hasText: new RegExp(esc, "i") }).first();
        const chosen = async () => frame.evaluate(([ref, wanted]) => {
          const el = document.querySelector(`[data-twref="${CSS.escape(ref)}"]`);
          const n = (t) => String(t || "").replace(/\s+/g, " ").trim();
          if (!el) return null;
          const v = n(el.value || el.innerText);
          return n(v).toLowerCase() === n(wanted).toLowerCase() || n(v).toLowerCase().includes(n(wanted).toLowerCase()) ? v : null;
        }, [String(body.ref), value]).catch(() => null);

        const tryGridCombo = async () => {
          await loc.dblclick({ timeout: 15_000 });
          await idle(page, 25_000);
          let tag = await frame.evaluate((ref) => document.querySelector(`[data-twref="${CSS.escape(ref)}"]`)?.tagName?.toLowerCase() || "", String(body.ref)).catch(() => "");
          if (tag === "select") {
            const r = await frame.evaluate(chooseOption, [String(body.ref), value]);
            if (!r.ok) throw new BrowserError(`Dropdown "${d.name}": ${r.reason}`);
            return;
          }
          await loc.click({ timeout: 10_000 });
          await page.keyboard.press("ArrowDown");
          await page.waitForTimeout(400);
          const item = pickMenu();
          if (await item.count()) {
            await item.click({ timeout: 10_000 });
            await page.keyboard.press("Tab");
            await idle(page, 20_000);
            return;
          }
          await loc.fill(value.slice(0, 80), { timeout: 10_000 });
          await page.keyboard.press("Tab");
          await idle(page, 20_000);
        };

        await loc.click({ timeout: 15_000 });
        await idle(page, 20_000).catch(() => {});
        if (await chosen()) {
          rec({ step: `LOV already "${value}" in "${d.name}"` });
          note = `"${d.name}" already shows "${value}".`;
          break;
        }
        try { await tryGridCombo(); } catch {
          const pick = loc.locator("xpath=ancestor::td[1]//button[contains(@aria-label,':Select') or contains(@aria-label,'Pick') or contains(@class,'siebui-icon-dropdown')]").first();
          if (await pick.count()) await pick.click({ timeout: 10_000 });
          else await page.keyboard.press("Control+Alt+KeyL").catch(() => page.keyboard.press("F2"));
          await idle(page, 45_000);
          const row = page.locator(".ui-dialog:visible tr.jqgrow, .ui-dialog:visible tr[role=row], .siebui-popup:visible tr").filter({ hasText: new RegExp(esc, "i") }).first();
          if (await row.count()) await row.click({ timeout: 10_000 });
          else {
            const cell = page.locator(".ui-dialog:visible td, .siebui-popup:visible td").filter({ hasText: new RegExp(esc, "i") }).first();
            if (!(await cell.count())) throw new BrowserError(`LOV value "${value}" was not found for "${d.name}". Snapshot the open list.`);
            await cell.click({ timeout: 10_000 });
          }
          await idle(page, 30_000);
        }
        await loc.press("Tab").catch(() => page.keyboard.press("Tab"));
        await idle(page, 25_000);
        const after = await chosen();
        if (!after) {
          const cell = await frame.evaluate(([ref, wanted]) => {
            const el = document.querySelector(`[data-twref="${CSS.escape(ref)}"]`);
            const td = el?.closest?.("td");
            return td ? String(td.innerText || td.textContent || "").replace(/\s+/g, " ").trim() : "";
          }, [String(body.ref), value]).catch(() => "");
          if (cell && new RegExp(esc, "i").test(cell)) {
            rec({ step: `LOV commit "${value}" for "${d.name}" (grid cell)` });
            note = `Chose LOV value "${value}" in "${d.name}" (cell shows "${cell}").`;
            break;
          }
          throw new BrowserError(`"${d.name}" still does not show "${value}" after LOV pick. Snapshot the row and try again.`);
        }
        rec({ step: `LOV pick "${value}" for "${d.name}"` });
        note = `Chose LOV value "${value}" in "${d.name}" (now "${after}").`;
        break;
      }
      case "scroll": {
        const dy = Math.max(-3000, Math.min(3000, Number(body.dy) || 600));
        if (Number.isFinite(body.x) && Number.isFinite(body.y)) await page.mouse.move(Number(body.x), Number(body.y));
        await page.mouse.wheel(0, dy);
        rec({ step: `Scroll ${dy > 0 ? "down" : "up"}` });
        break;
      }
      case "wait": {
        await page.waitForTimeout(Math.max(100, Math.min(15_000, Number(body.ms) || 1000)));
        break;
      }
      case "back": { await page.goBack({ timeout: 30_000 }).catch(() => {}); rec({ step: "Go back" }); break; }
      case "switch_page": {
        const pages = s.ctx.pages().filter((p) => !p.isClosed());
        const i = Number(body.index);
        if (!pages[i]) throw new BrowserError(`No page ${i}; ${pages.length} open.`);
        s.page = page = pages[i];
        await page.bringToFront();
        break;
      }
      case "fill_secret": {
        // The value comes from the credential vault through the agent server and
        // is typed straight into the field. It is never returned or recorded.
        if (!hostAllowed(page.url(), body.secretHosts || [])) throw new BrowserError("This credential may not be used on this site.", 403);
        let d, loc;
        if (body.ref) {
          d = await this.describe(id, body.ref);
          ({ loc } = await this.locate(page, body.ref));
        } else {
          // Human takeover: fill the field the person clicked into.
          for (const frame of page.frames()) {
            const f = await frame.evaluate(() => { const el = document.activeElement; return el && /^(INPUT|TEXTAREA)$/.test(el.tagName) ? { tag: el.tagName.toLowerCase(), type: el.type || "", name: (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("name") || el.id || "").slice(0, 80), password: el.type === "password" } : null; }).catch(() => null);
            if (f) { d = f; loc = frame.locator(":focus").first(); break; }
          }
          if (!d) throw new BrowserError("Click into the field first, then fill the credential.");
        }
        if (!["input", "textarea"].includes(d.tag)) throw new BrowserError("Credentials can only be filled into a text or password field.");
        await loc.fill(String(body.value ?? ""), { timeout: 15_000 });
        rec({ step: `Fill saved credential "${body.label || "credential"}" (${body.field || "value"}) into "${d.name}"` });
        note = `Filled ${body.field || "the value"} into "${d.name}".`;
        break;
      }
      case "login": {
        // Signs in with a saved credential: finds the password field (any frame)
        // and the text field before it, fills both and submits. Values come from
        // the vault through the agent server and are never returned or recorded.
        if (!hostAllowed(page.url(), body.secretHosts || [])) throw new BrowserError("This credential may not be used on this site.", 403);
        if (!body.username || !body.password) throw new BrowserError("The saved credential is incomplete.");
        let done = false;
        for (const frame of page.frames()) {
          const pw = frame.locator("input[type=password]:visible").first();
          if (!(await pw.count().catch(() => 0))) continue;
          const user = frame.locator("input:visible:not([type=password]):not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio])");
          const n = await user.count().catch(() => 0);
          if (!n) throw new BrowserError("Found a password field but no user name field.");
          // The user name field is the last text field that comes before the password field.
          const pwBox = await pw.boundingBox().catch(() => null);
          let pick = user.first();
          for (let i = 0; i < n; i++) {
            const b = await user.nth(i).boundingBox().catch(() => null);
            if (b && pwBox && b.y <= pwBox.y) pick = user.nth(i);
          }
          await pick.fill(String(body.username), { timeout: 15_000 });
          await pw.fill(String(body.password), { timeout: 15_000 });
          await pw.press("Enter");
          done = true;
          break;
        }
        if (!done) throw new BrowserError("No sign-in form on this page.");
        await settle();
        await page.waitForTimeout(1500);
        const still = await page.locator("input[type=password]:visible").count().catch(() => 0);
        rec({ step: `Sign in with saved credential "${body.label || "credential"}"` });
        note = still ? "Submitted the sign-in form, but a password field is still showing: the sign-in may have failed or needs an OTP." : "Signed in.";
        if (siebelApp(page.url())) {
          s.app = siebelApp(page.url());
          s.signedIn = !still; // also with a Session Warning: this browser then has a session of its own to end
          const warning = await pageState(page) === "warning";
          data = { signedIn: !still && !warning, sessionWarning: warning };
          if (warning) note = "The DMS shows a Session Warning: this login is in use somewhere else.";
        }
        break;
      }
      default:
        throw new BrowserError(`Unknown action "${a}"`);
    }
    if (s.blockedNav) {
      note = `${note} Navigation to ${s.blockedNav} was blocked: this browser may only open ${s.allowedHosts.join(", ")}.`.trim();
      s.blockedNav = null;
      if (page.url().startsWith("chrome-error:")) await page.goBack({ timeout: 15_000 }).catch(() => {});
    }
    if (!s.signedIn && looksSignedIn(page.isClosed() ? "" : page.url()) && await pageState(page) === "app") { s.signedIn = true; s.app = siebelApp(page.url()); }
    await this.writeState(id, s);
    return { ok: true, note, url: page.isClosed() ? "" : page.url(), title: await page.title().catch(() => ""), controller: s.controller, dialogs: s.dialogs.slice(-3), ...(data ? { data } : {}) };
  }

  async screenshot(id, quality = 60) {
    const s = this.sessions.get(id);
    if (!s) throw new BrowserError("No open session", 404);
    const page = this.activePage(s);
    if (!page) throw new BrowserError("No page open", 404);
    return page.screenshot({ type: "jpeg", quality: Math.max(20, Math.min(90, quality)), timeout: 15_000 });
  }

  recording(id) {
    const s = this.sessions.get(id);
    return s ? s.recording.slice() : [];
  }
}
