// One owner for a Siebel (Tata DMS) login, for every AI employee and every AI provider.
//
// Siebel allows one session per login. So this file, not the AI, decides when a login is signed in and signed out:
//   1. the login is reserved in the database (one AI OS server at a time) and kept reserved while it is used;
//   2. what an interrupted run left behind is ended before anything new starts;
//   3. the employee gets a browser that is already signed in, whichever provider runs it;
//   4. the next queued task of the SAME employee continues in the same session. Another employee never does: the login is
//      signed out, with proof, before it changes hands;
//   5. the reservation is given back only after the browser host has proven the sign-out.
import { createBrowserClient, browserConfig } from "./browser/client.js";
import { browserSessionId, dmsLoginCredential } from "./dmsBrowser.js";

export const LEASE_SECONDS = 300;
const RENEW_MS = 60_000;
const LINGER_MS = 45_000; // time for the next queued task to be picked up
const clip = (s, n) => String(s ?? "").slice(0, n);

export const managedDms = (agent) => !!dmsLoginCredential(agent) && /\/siebel\/app\//i.test(agent?.access?.browser?.start_url || "");
// Fixed look-ups (estimate) and scripts (invoice) sign in when their first DMS step comes.
export const scriptedDms = (agent) => agent?.access?.ev_estimate === true || agent?.access?.pv_estimate === true || agent?.access?.bodyshop_invoice === true;

const open = new Map(); // login → session kept for the next task of its employee
const active = new Map(); // login → { s, taskId } of the task that is running now
export const activeLogin = (cred, taskId) => { const x = active.get(cred); return x && x.taskId === taskId ? x.s : null; };
const refusedUntil = new Map(); // a refused password is not tried again for a while: that would lock the login
const REFUSED_PAUSE_MS = 30 * 60_000;
export const forgetRefused = () => refusedUntil.clear();
const tails = new Map(); // login → tail of its queue in this server

export async function withLoginQueue(name, fn) {
  const prev = tails.get(name) || Promise.resolve();
  let release;
  const mine = prev.then(() => new Promise((r) => { release = r; }));
  tails.set(name, mine);
  await prev;
  try { return await fn(); } finally {
    await Promise.resolve();
    release();
    if (tails.get(name) === mine) tails.delete(name);
  }
}

export class DmsWait extends Error {
  constructor(kind, message) { super(message); this.kind = kind; } // "busy" (another AI employee), "warning" (someone else), "refused", "down"
}

function createSession({ deps, agent, cred }) {
  const conf = browserConfig(deps.cfg);
  const client = conf ? (deps.browserClientFactory || createBrowserClient)(conf) : null;
  const wait = deps.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const { store } = deps;
  const owner = `${deps.cfg?.runnerId || "ai-os"}:${crypto.randomUUID()}`; // this session, not the employee: a second session of the same employee is refused too
  const sid = browserSessionId(agent);
  const s = { cred, sid, client, agent, task: null, tasks: 0, timer: null, linger: null };
  const policyOf = (a) => ({ startUrl: a.access.browser.start_url, allowedHosts: a.access.browser.allowed_hosts || [] });
  const url = (a, cmd) => { const u = new URL(policyOf(a).startUrl); u.search = `?SWECmd=${cmd}`; return u.href; };
  const act = (a, body) => client.act(sid, { ...body, allowedHosts: policyOf(a).allowedHosts });
  const log = (action, summary, detail = {}) => Promise.resolve(store.log?.({
    actor_type: "agent", actor_agent: s.agent.id, action, entity_type: "task", entity_id: s.task?.id || null, summary: clip(summary, 480), detail: { login: cred, ...detail },
  })).catch(() => {});

  s.reserve = async (a, t) => {
    if (!store.leaseDmsLogin) return;
    let l;
    try { l = await store.leaseDmsLogin(cred, owner, a.id, t?.id || null, LEASE_SECONDS); } catch (err) { throw new DmsWait("busy", `The DMS login could not be reserved (${clip(err.message, 160)}).`); }
    if (!l.granted) throw new DmsWait("busy", `The DMS login "${cred}" is reserved by another AI OS run.`);
    s.agent = a; s.task = t;
    if (!s.timer) {
      s.timer = setInterval(() => { store.leaseDmsLogin(cred, owner, s.agent.id, s.task?.id || null, LEASE_SECONDS).catch(() => {}); }, RENEW_MS);
      s.timer.unref?.();
    }
  };
  s.free = async () => {
    clearInterval(s.timer); s.timer = null;
    await store.releaseDmsLogin?.(cred, owner).catch(() => {});
  };
  s.status = async () => {
    try { return await client.status(sid); } catch (err) { throw new DmsWait("down", `The browser server does not answer (${clip(err.message, 160)}).`); }
  };
  // Proven by the browser host: it fails unless the DMS asks for a new sign-in.
  s.signOut = async (why) => {
    let last = "";
    for (let i = 0; i < 2; i++) {
      try {
        await act(s.agent, { action: "goto", url: url(s.agent, "Logoff") });
        await log("dms.signed_out", `Signed out of the DMS, checked on the sign-in page (${why}).`, { tasks: s.tasks });
        return true;
      } catch (err) { last = String(err.message || err); if (err.status === 409) break; await wait(3000); }
    }
    await log("dms.sign_out_failed", `The DMS sign-out was not confirmed (${why}): ${last}. The login stays reserved; the next run ends this session first.`);
    return false;
  };
  s.signIn = async (a) => {
    if ((refusedUntil.get(cred) || 0) > Date.now()) throw new DmsWait("refused", `The DMS refused the login "${cred}" a short time ago. Please check the password in AI OS, Browser & Credentials.`);
    let c;
    try { c = await store.credentialForAgent(cred, a.id); } catch { throw new DmsWait("refused", `The saved login "${cred}" is not available to this employee (AI OS, Browser & Credentials).`); }
    if (!c?.username || !c?.secret) throw new DmsWait("refused", `The saved login "${cred}" is incomplete.`);
    for (let i = 0; ; i++) {
      await act(a, { action: "goto", url: url(a, "Start") });
      const r = await act(a, { action: "login", username: c.username, password: c.secret, label: cred, secretHosts: c.allowed_hosts });
      if (r.data?.signedIn) { await log("dms.signed_in", "Signed in to the DMS."); return; }
      // Never tried twice: a wrong password entered again can lock the Tata account.
      if (!r.data?.sessionWarning) refusedUntil.set(cred, Date.now() + REFUSED_PAUSE_MS);
      if (!r.data?.sessionWarning) throw new DmsWait("refused", `The DMS did not accept the sign-in. ${clip((r.dialogs || []).slice(-1)[0]?.message || r.note || "", 200)}`.trim());
      // Our own session was ended before this, so the other one belongs to somebody else. It is left alone.
      await s.signOut("Session Warning at sign-in");
      if (i >= 1) throw new DmsWait("warning", "Session Warning: this DMS login is in use outside AI OS (a person, or a session that has not timed out yet). It was left alone.");
      await wait(20_000);
    }
  };
  // For the fixed look-ups: ends what is left of this login's session, then signs in.
  s.signInFresh = async (a) => {
    if ((await s.status()).signedIn && !(await s.signOut("a new sign-in is needed"))) throw new DmsWait("busy", "The earlier DMS session could not be ended yet.");
    await s.signIn(a);
  };
  // Leaves this browser signed in and on a normal page, or throws DmsWait.
  s.prepare = async (a, t) => {
    const kept = s.tasks > 0;
    await s.reserve(a, t);
    if (!client) return;
    const st = await s.status();
    if (st.controller === "human") throw new DmsWait("busy", "A person has taken control of this DMS browser.");
    if (kept && st.signedIn) {
      await log("dms.session_continued", `Continues in the DMS session that is already open (task ${s.tasks + 1} of this sign-in).`);
    } else {
      // Opening the browser ends what a crash left behind; a session still marked as signed in is ended here.
      if (!st.open) await client.open(sid, { allowedHosts: policyOf(a).allowedHosts });
      if (st.signedIn || (!st.open && (await s.status()).signedIn)) {
        if (!(await s.signOut("left by an interrupted run"))) throw new DmsWait("busy", "An earlier DMS session of AI OS could not be ended yet.");
      }
      if (!scriptedDms(a)) await s.signIn(a);
    }
    s.tasks += 1;
  };
  s.end = async (why) => {
    clearTimeout(s.linger); s.linger = null;
    if (open.get(cred) === s) open.delete(cred);
    let out = true;
    if (client) {
      const st = await client.status(sid).catch(() => null);
      // A person who took control keeps the browser; the next run ends whatever is left before it signs in.
      if (st?.controller !== "human" && (!st || st.signedIn)) out = await s.signOut(why);
    }
    // Not proven: the reservation is not given back. It runs out by itself (5 minutes) and the next run ends what is left first.
    if (out) await s.free(); else { clearInterval(s.timer); s.timer = null; }
    return out;
  };
  return s;
}

/**
 * Runs one task with the DMS login of its employee. `run()` returns { clean }: false when the page may hold unsaved
 * work or the run broke off, so the next task must not continue on it.
 */
export async function withDmsLogin({ agent, task, deps }, run) {
  const cred = dmsLoginCredential(agent);
  // Waiting for its turn is not a hang: the run keeps reporting.
  const turn = setInterval(() => deps.onProgress?.(task.id), RENEW_MS);
  turn.unref?.();
  return withLoginQueue(cred, async () => {
    clearInterval(turn);
    let s = open.get(cred);
    open.delete(cred);
    if (s) { clearTimeout(s.linger); s.linger = null; }
    // Another employee's session is never used: it is signed out with proof first, or this task waits.
    if (s && s.agent.id !== agent.id) {
      if (!(await s.end("handover to another employee"))) throw new DmsWait("busy", "The DMS session of the employee before could not be signed out yet.");
      s = null;
    }
    s ||= createSession({ deps, agent, cred });
    try { await s.prepare(agent, task); } catch (err) {
      if (s.timer) await s.end("the task could not start"); // without a timer the login was never reserved
      throw err instanceof DmsWait ? err : new DmsWait("down", `The DMS could not be opened: ${clip(err.message, 200)}`);
    }
    active.set(cred, { s, taskId: task.id });
    let r = { clean: false };
    try { r = (await run()) || { clean: false }; return r.value; } finally {
      active.delete(cred);
      const more = r.clean && !deps.stopping?.() && await Promise.resolve(deps.store.dmsAgentHasWork?.(agent.id, task.id)).catch(() => false);
      if (more) {
        open.set(cred, s);
        s.linger = setTimeout(() => { withLoginQueue(cred, async () => { if (open.get(cred) === s) await s.end("no further task"); }).catch(() => {}); }, deps.dmsLingerMs ?? LINGER_MS);
      } else await s.end(r.clean ? "no further task" : "the run did not end cleanly");
    }
  });
}

// A second login of the same script (invoice: parts, manager), reserved for as long as it is used.
export async function reserveLogin({ store, cfg, cred, agent, task }) {
  if (!store.leaseDmsLogin) return { granted: true, free: async () => {} };
  const owner = `${cfg?.runnerId || "ai-os"}:${crypto.randomUUID()}`;
  const l = await store.leaseDmsLogin(cred, owner, agent.id, task.id, LEASE_SECONDS).catch(() => ({ granted: false }));
  if (!l.granted) return { granted: false, free: async () => {} };
  const timer = setInterval(() => { store.leaseDmsLogin(cred, owner, agent.id, task.id, LEASE_SECONDS).catch(() => {}); }, RENEW_MS);
  timer.unref?.();
  return { granted: true, free: async (signedOut = true) => { clearInterval(timer); if (signedOut) await store.releaseDmsLogin(cred, owner).catch(() => {}); } };
}

// Did this run change something on the page that may not be saved? Then the next task gets a fresh sign-in.
const touched = new Set();
const searching = new Set(); // tasks that opened a search form while nothing was changed
export const noteEdit = (taskId) => { if (taskId) touched.add(taskId); };
// What is typed between a list's Query and Go buttons is a search, also when the page does not say so. It is no change.
export function noteClick(taskId, name) {
  if (!taskId) return;
  if (/:Query$/i.test(name || "")) { if (!touched.has(taskId)) searching.add(taskId); return; }
  if (/:Go$/i.test(name || "") && searching.has(taskId)) touched.delete(taskId);
  if (/:(Go|Cancel|New|Submit|Update)$|New Job Card/i.test(name || "")) searching.delete(taskId);
}
export function endedCleanly(task) {
  const edited = touched.delete(task?.id);
  searching.delete(task?.id);
  return task?.status === "completed" && (!edited || /^RESULT:[ \t]*(OPENED|EXISTS)\b/m.test(task.output || ""));
}

// When the server stops: sessions kept for a next task are signed out.
export async function endDmsSessions() {
  await Promise.allSettled([...open.values()].map((s) => withLoginQueue(s.cred, async () => { if (open.get(s.cred) === s) await s.end("the server is stopping"); })));
}
