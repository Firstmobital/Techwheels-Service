// The DMS session lifecycle against a stand-in for Siebel that keeps ONE server session per login, like the real one:
// a second sign-in, or loading the start page again while signed in, shows a Session Warning.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { BrowserPool } from "../src/pool.js";
import { isLogoff, isStart, looksSignedIn, siebelApp } from "../src/session.js";

const APP = "/siebel/app/workshop/enu";
const WARN = "<title>Siebel</title><p>Session Warning Message</p><p>You have initiated a Siebel session while another Siebel session is currently active.</p>";
const LOGIN = `<title>Siebel Workshop</title><form method="post" action="${APP}?SWECmd=Login"><input name="u" aria-label="User ID"><input name="p" type="password"><button>Login</button></form>`;
let site, base, dirs = [], live, warnings, logoffWorks, n = 0;
before(async () => {
  site = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x"), cmd = u.searchParams.get("SWECmd");
    const sid = /sid=(\w+)/.exec(req.headers.cookie || "")?.[1];
    const html = (body, h = {}) => { res.writeHead(200, { "content-type": "text/html", ...h }); res.end(body); };
    const warn = () => { warnings++; html(WARN); };
    if (req.method === "POST") {
      if (live && live !== sid) return warn();
      live = `s${++n}`;
      res.writeHead(302, { "set-cookie": `sid=${live}; Path=/; HttpOnly`, location: `${APP}?SWECmd=GotoView&SWEView=Home` });
      return res.end();
    }
    if (cmd === "Logoff") { if (logoffWorks && sid === live) live = null; return html(LOGIN); }
    if (cmd === "GotoView") return sid && sid === live ? html("<title>Home</title><p>Welcome Back</p><input aria-label='Draft'><script>window.onbeforeunload = (e) => { e.preventDefault(); return 'x'; }</script>") : html(LOGIN);
    return sid && sid === live ? warn() : html(LOGIN);
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${site.address().port}${APP}`;
});
const pools = [];
after(async () => { site.close(); for (const d of dirs) await fs.rm(d, { recursive: true, force: true }); });
beforeEach(() => { live = null; warnings = 0; logoffWorks = true; });
async function make(dir, o = {}) {
  if (!dir) { dir = await fs.mkdtemp(path.join(os.tmpdir(), "bs-")); dirs.push(dir); }
  const pool = new BrowserPool({ chromium, dataDir: dir, executablePath: process.env.BROWSER_EXECUTABLE, signOutOptions: { waitMs: 1200, timeoutMs: 5000 }, ...o });
  pools.push(pool);
  return { pool, dir };
}
const hosts = ["127.0.0.1"];
const go = (pool, url, id = "pv") => pool.act(id, "agent", { action: "goto", url, allowedHosts: hosts });
const login = async (pool, id = "pv") => { await go(pool, `${base}?SWECmd=Start`, id); return pool.act(id, "agent", { action: "login", username: "u", password: "p", secretHosts: hosts }); };
const kill = async (pool, id = "pv") => { const s = pool.sessions.get(id); pool.sessions.delete(id); clearTimeout(s.saveTimer); await s.ctx.close(); }; // a crash: no sign-out

test("addresses", () => {
  assert.equal(siebelApp("https://h/siebel/app/workshop/enu?SWECmd=Start"), "https://h/siebel/app/workshop/enu");
  assert.equal(siebelApp("https://lifekaplan.example/"), "");
  assert.ok(isLogoff("https://h/siebel/app/workshop/enu?SWECmd=Logoff") && !isLogoff("https://x.example/?SWECmd=Logoff"));
  assert.ok(isStart("https://h/siebel/app/workshop/enu") && isStart("https://h/siebel/app/workshop/enu?SWECmd=Start") && !isStart("https://h/siebel/app/workshop/enu?SWECmd=GotoView"));
  assert.ok(looksSignedIn("https://h/siebel/app/workshop/enu?SWECmd=GotoView&SWEView=A") && !looksSignedIn("https://h/siebel/app/workshop/enu?SWECmd=Logoff"));
});

test("sign-out is proven, also with an unsaved row; an unproven one is an error and keeps the mark", async () => {
  const { pool } = await make();
  const r = await login(pool);
  assert.deepEqual(r.data, { signedIn: true, sessionWarning: false });
  assert.equal(pool.status("pv").signedIn, true);
  await pool.sessions.get("pv").page.getByLabel("Draft").fill("unsaved");
  const out = await go(pool, `${base}?SWECmd=Logoff`);
  assert.deepEqual([out.data.signedOut, live, pool.status("pv").signedIn], [true, null, false]);
  await login(pool);
  logoffWorks = false;
  await assert.rejects(go(pool, `${base}?SWECmd=Logoff`), /could not be confirmed/);
  assert.equal(pool.status("pv").signedIn, true);
  logoffWorks = true;
  await pool.close("pv");
  assert.equal(live, null);
});

test("the start page is never loaded a second time while signed in", async () => {
  const { pool } = await make();
  await login(pool);
  const r = await go(pool, `${base}?SWECmd=Start`);
  assert.match(r.note, /Already signed in/);
  assert.equal(warnings, 0);
  assert.match(pool.status("pv").url, /GotoView/);
  await pool.close("pv");
});

test("closing, clearing and stopping the server sign out first", async () => {
  const { pool } = await make();
  await login(pool); await pool.close("pv"); assert.equal(live, null);
  await login(pool); await pool.reset("pv"); assert.equal(live, null);
  await login(pool); await pool.sweepIdle(Date.now() + 2 * 3600_000); assert.equal(live, null);
});

test("a browser that was cut off ends its old session and does not cause a Session Warning", async () => {
  const a = await make();
  await login(a.pool);
  await kill(a.pool);
  assert.ok(live, "the DMS still holds the session");
  const b = await make(a.dir);
  await b.pool.ensure("pv", { allowedHosts: hosts });
  assert.equal(live, null);
  assert.equal(b.pool.status("pv").signedIn, false);
  const snap = await b.pool.snapshot("pv");
  assert.match(snap.note, /restarted.*search the DMS/i);
  assert.equal((await b.pool.snapshot("pv")).note, undefined);
  assert.equal((await login(b.pool)).data.sessionWarning, false);
  assert.equal(warnings, 0);
  await b.pool.close("pv");
});

test("a profile saved before this change is recovered too", async () => {
  const a = await make();
  await login(a.pool);
  await kill(a.pool);
  const f = path.join(a.dir, "pv", "tw-state.json");
  const { app, signedIn, ...old } = JSON.parse(await fs.readFile(f, "utf8"));
  assert.ok(app && signedIn);
  await fs.writeFile(f, JSON.stringify(old));
  const b = await make(a.dir);
  await b.pool.ensure("pv", { allowedHosts: hosts });
  assert.equal(live, null);
  await b.pool.close("pv");
});

test("someone else's session: reported as a warning and left alone", async () => {
  const { pool } = await make();
  live = "person";
  const r = await login(pool);
  assert.deepEqual(r.data, { signedIn: false, sessionWarning: true });
  await go(pool, `${base}?SWECmd=Logoff`);
  assert.equal(live, "person");
  await pool.close("pv");
});

test("a browser in the middle of a task is not closed to make room", async () => {
  const { pool } = await make(null, { maxSessions: 1 });
  await login(pool);
  await assert.rejects(pool.ensure("ev", { allowedHosts: hosts }), /busy/);
  assert.ok(live);
  pool.sessions.get("pv").last = Date.now() - 10 * 60_000;
  await pool.ensure("ev", { allowedHosts: hosts });
  assert.equal(live, null);
  await pool.close("ev");
});
