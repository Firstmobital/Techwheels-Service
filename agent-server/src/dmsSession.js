// The DMS session as the fixed look-ups use it (DBL-0378): all look-ups of a task go on in one session.
//
// The login itself belongs to dmsLogin.js: it reserves it, signs in, hands the session only to the next task of the same
// employee, and proves the sign-out. The sign-in code below is used only where no runner holds the login.
import { reuseSignedInPage } from "./tools/browser.js";
import { activeLogin } from "./dmsLogin.js";

const WARNING = /session warning|concurrent session|another (?:active |siebel )?session|initiated a siebel session/i;
const REFUSED = /(user (?:id|name)|password|login|credentials?)[^.]{0,60}(incorrect|invalid|not valid|wrong|locked|expired)|(incorrect|invalid|wrong) (user|password|login)/i;
const REFUSED_PAUSE_MS = 30 * 60_000; // a refused password is not tried again and again: that would lock the login
const refused = new Map(); // login name → time until which it is not tried
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/** The DMS cannot be used now, but later it can: the task goes on by itself then. */
export class DmsBusy extends Error { constructor(message) { super(message); this.later = true; } }
/** A person has to do something first. */
export class DmsStop extends Error {}

export async function dmsPage(client, id) {
  const s = await client.snapshot(id);
  const frames = s?.frames || [];
  return {
    url: String(s?.url || ""), title: squash(s?.title), dialogs: s?.dialogs || [], text: squash(frames.map((f) => f.text).join(" ")),
    password: frames.some((f) => (f.elements || []).some((e) => /^\[\S+\] password\b/.test(e))),
  };
}
const inside = (p) => !p.password && (/SWECmd=GotoView/i.test(p.url) || /\bhome\b/i.test(p.title));
const address = (policy, cmd) => new URL(`?SWECmd=${cmd}`, policy.startUrl).href;

/** True when this browser is signed in to the DMS and its page answers. */
export async function dmsSignedIn(client, id, policy) {
  if (!client.status || !policy.startUrl) return false;
  const st = await client.status(id).catch(() => null);
  if (!st?.open || !reuseSignedInPage(st.url, policy.startUrl, policy.startUrl)) return false;
  const p = await dmsPage(client, id).catch(() => null);
  return !!p && !p.password && !WARNING.test(p.text);
}

/** Signs out and checks that the sign-in page is back. A session left open locks the login for 15 to 20 minutes. */
export async function dmsSignOut({ client, id, policy, wait = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 5 }) {
  for (let i = 0; i < 2; i++) {
    try { await client.act(id, { action: "goto", url: address(policy, "Logoff"), allowedHosts: policy.allowedHosts }); } catch (err) { if (err.status === 409) return false; }
    for (let n = 0; n < tries; n++) {
      const p = await dmsPage(client, id).catch(() => null);
      if (p?.password || /SWECmd=Logoff/i.test(p?.url || "")) return true;
      await wait(1500);
    }
  }
  return false;
}

export function createDmsSession({ client, id, policy, store, agent, task, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const name = policy.loginCredential;
  const act = (body) => client.act(id, { ...body, allowedHosts: policy.allowedHosts });

  async function reserve() {
    if (!store.leaseCredential) return;
    for (let i = 0; ; i++) {
      const l = await store.leaseCredential(name, agent.id, task?.id || null).catch(() => { throw new DmsBusy("The DMS login could not be reserved."); });
      if (l.granted) return;
      if (i >= 9) throw new DmsBusy("Another AI employee is using the DMS login now.");
      await wait(20_000);
    }
  }

  async function signIn() {
    if ((refused.get(name) || 0) > Date.now()) throw new DmsStop(`The DMS refused the login "${name}" a short time ago. Please check the password in AI OS, Browser & Credentials.`);
    const cred = await store.credentialForAgent(name, agent.id).catch(() => { throw new DmsStop(`The login "${name}" is not given to this employee (AI OS → Browser & Credentials).`); });
    if (!cred?.username || !cred?.secret) throw new DmsStop(`The saved login "${name}" is incomplete.`);
    for (let attempt = 0; ; attempt++) {
      const since = new Date(Date.now() - 1000).toISOString();
      await act({ action: "goto", url: policy.startUrl });
      let p;
      for (let i = 0; i < 14; i++) { p = await dmsPage(client, id); if (p.password || inside(p) || WARNING.test(p.text)) break; await wait(1500); }
      if (inside(p)) return;
      let said = "";
      if (p.password) {
        const r = await act({ action: "login", username: cred.username, password: cred.secret, label: name, secretHosts: cred.allowed_hosts });
        for (let i = 0; i < 14; i++) {
          p = await dmsPage(client, id);
          said = squash([...(r?.dialogs || []), ...p.dialogs].filter((d) => !d.at || d.at >= since).map((d) => d.message).join(" "));
          if (inside(p) || WARNING.test(`${said} ${p.text}`) || REFUSED.test(`${said} ${p.text}`)) break;
          await wait(1500);
        }
      }
      const seen = `${said} ${p.text}`;
      const warning = WARNING.test(seen);
      if (!warning && inside(p)) return;
      if (/\botp\b|one.?time password/i.test(seen)) { await out(); throw new DmsStop("The DMS asks for an OTP. A person has to sign in."); }
      if (!warning && REFUSED.test(seen)) {
        refused.set(name, Date.now() + REFUSED_PAUSE_MS);
        throw new DmsStop(`The DMS refused the login "${name}". Please check the password in AI OS, Browser & Credentials.`);
      }
      // Our own half session is ended; the other session is never touched. It may be an old one that ends by itself.
      await out();
      if (attempt >= 2) throw new DmsBusy(warning ? "The DMS says this login is already in use (Session Warning)." : `The DMS sign-in did not work (page "${p.title.slice(0, 80) || "without a title"}"${said ? `, it said: ${said.slice(0, 200)}` : ""}).`);
      await wait(warning ? 60_000 : 10_000);
    }
  }
  const out = () => activeLogin(name, task?.id)?.signOut("the session no longer answers") ?? dmsSignOut({ client, id, policy, wait });

  /** Signed in, by going on in the open session or by signing in. Returns whether an open session was used. */
  async function open() {
    const login = activeLogin(name, task?.id);
    if (login) {
      if (await dmsSignedIn(client, id, policy)) return true;
      try { await login.signInFresh(agent); } catch (err) { throw err.kind === "refused" ? new DmsStop(err.message) : new DmsBusy(err.message); }
      return false;
    }
    await reserve();
    if (await dmsSignedIn(client, id, policy)) return true;
    if (client.open) await client.open(id, { url: address(policy, "Logoff"), allowedHosts: policy.allowedHosts }); // a run that was cut off may still be signed in
    await signIn();
    return false;
  }

  let tail = Promise.resolve();
  return {
    /**
     * Runs the steps in the session, one job after the other. An open session that no longer answers (Siebel ended it,
     * the page hangs) is replaced once by a fresh sign-in; `work` must keep what it already has.
     */
    run(work) {
      const mine = tail.then(async () => {
        const reused = await open();
        try { return await work(); } catch (err) {
          const hung = /timeout|timed out|aborted|closed/i.test(String(err.message || err.name));
          if (err.status === 409 || err.later || err instanceof DmsStop || !(reused || hung)) throw err;
          await out();
          await open();
          return work();
        }
      });
      tail = mine.catch(() => {});
      return mine;
    },
  };
}
/** Tests only. */
export const forgetRefusedLogins = () => refused.clear();
