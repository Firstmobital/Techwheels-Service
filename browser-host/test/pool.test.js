// End-to-end: a real Chromium against a local site with a sign-in form that
// sets a SESSION cookie. Covers snapshot refs, credential fill (never echoed),
// navigation allow-list, dialogs, human takeover + recording, and recovery of
// the signed-in session after the browser is closed and reopened.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { BrowserPool, hostAllowed, isInternalHost } from "../src/pool.js";
import { createServer } from "../src/server.js";

const SECRET = "s3cret-Value-NeverShown";
let site, base, dataDir, pool, api, apiBase;
const TOKEN = "t".repeat(32);

before(async () => {
  site = http.createServer((req, res) => {
    const cookie = req.headers.cookie || "";
    if (req.url === "/login" && req.method === "POST") {
      let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
        const p = new URLSearchParams(b);
        if (p.get("user") === "RM_TEST" && p.get("pass") === SECRET) {
          res.writeHead(302, { "set-cookie": "sid=abc123; Path=/; HttpOnly", location: "/home" }); // session cookie (no Expires)
        } else res.writeHead(302, { location: "/?bad=1" });
        res.end();
      });
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    if (req.url.startsWith("/lov")) return res.end(`<title>Pick</title><table><tr class="jqgrow"><td id="1_Type">&nbsp;</td></tr></table><ul id="m" class="ui-autocomplete" style="display:none"><li>Accident</li></ul><script>
      const c=document.getElementById("1_Type");let v="";(c.onclick=()=>{if(c.querySelector("input"))return;c.innerHTML='<input name="Service_Type" aria-label="Service_Type">';const i=c.firstChild;i.focus();
      i.onkeydown=(e)=>{if(e.key==="ArrowDown")m.style.display="block";if(e.key==="Tab"){e.preventDefault();m.style.display="none";if(v&&!confirm(${JSON.stringify(req.url === "/lov" ? "Dear User,\nKindly Ensure to re-check correct contact details of this Customer (Contact No)" : "Delete the record?")}))v="";c.textContent=v}}})();
      m.onclick=()=>{v="Accident";c.querySelector("input").value=v}</script>`);
    if (req.url === "/busy") return res.end(`<title>Huge list</title><p>Loading</p><script>setTimeout(() => { const t = Date.now(); while (Date.now() - t < 5000) {} }, 300)</script>`);
    if (req.url === "/home") {
      if (!cookie.includes("sid=abc123")) return res.end("<title>Login needed</title><p>Signed out</p>");
      return res.end(`<title>Showroom Home</title><h1>Welcome RM_TEST</h1>
        <button onclick="if(confirm('Really create?')) document.body.dataset.created='1'; document.getElementById('o').textContent = document.body.dataset.created ? 'created' : 'cancelled'">Create Opportunity</button>
        <button onclick="document.getElementById('o').textContent = confirm('Please click on Estimate button') && confirm('SR changes are not allowed after job card creation.') ? 'jobcard' : 'stopped'">New Job Card</button>
        <span id="o"></span><a href="https://example.org/">Elsewhere</a>`);
    }
    res.end(`<title>Siebel Showroom</title><form method="post" action="/login">
      <label for="u">User ID</label><input id="u" name="user"><label for="p">Password</label><input id="p" name="pass" type="password">
      <button type="submit">Login</button></form>`);
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${site.address().port}`;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "bh-"));
  pool = new BrowserPool({ chromium, dataDir, maxSessions: 2, busyMs: 0, executablePath: process.env.BROWSER_EXECUTABLE });
  api = createServer({ pool, token: TOKEN });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  apiBase = `http://127.0.0.1:${api.address().port}`;
});

after(async () => {
  for (const s of pool.list()) await pool.close(s.id);
  api.close(); site.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

const call = async (pathname, body, actor = "agent") => {
  const res = await fetch(`${apiBase}${pathname}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "x-actor": actor }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: res.headers.get("content-type")?.includes("json") ? await res.json() : null };
};
const refFor = (snap, re) => {
  for (const f of snap.frames) for (const line of f.elements) if (re.test(line)) return /^\[([\d-]+)\]/.exec(line)[1];
  throw new Error(`no element matching ${re}`);
};

test("hostAllowed matches exact and wildcard hosts", () => {
  assert.equal(hostAllowed("https://evcarsdms.inservices.tatamotors.com/x", ["evcarsdms.inservices.tatamotors.com"]), true);
  assert.equal(hostAllowed("https://a.b.tatamotors.com/", ["*.tatamotors.com"]), true);
  assert.equal(hostAllowed("https://tatamotors.com.evil.io/", ["*.tatamotors.com"]), false);
  assert.equal(hostAllowed("file:///etc/passwd", ["x.com"]), false);
});

test("internal addresses are recognised", () => {
  for (const u of ["http://169.254.169.254/opc/v2/", "http://10.0.0.5/", "http://localhost:7400/", "http://browser-host:7400/", "http://[::1]/", "http://172.20.0.2/"]) assert.equal(isInternalHost(u), true, u);
  for (const u of ["https://evcarsdms.inservices.tatamotors.com/", "https://8.8.8.8/"]) assert.equal(isInternalHost(u), false, u);
});

test("rejects calls without the token", async () => {
  const res = await fetch(`${apiBase}/s/agent-a/snapshot`);
  assert.equal(res.status, 401);
});

test("sign in with a vault credential, allow-list, dialogs, takeover, recovery", { timeout: 120_000 }, async () => {
  const id = "agent-a";
  const hosts = ["127.0.0.1"];
  let r = await call(`/s/${id}/open`, { url: `${base}/`, allowedHosts: hosts });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  let snap = (await call(`/s/${id}/snapshot`)).json;
  assert.equal(snap.title, "Siebel Showroom");
  const user = refFor(snap, /"User ID"/), pass = refFor(snap, /password "Password"/);

  // Plain fill refuses a password field.
  r = await call(`/s/${id}/act`, { action: "fill", ref: pass, text: "x" });
  assert.equal(r.status, 400);
  // Secret fill refuses a host outside the credential's hosts.
  r = await call(`/s/${id}/act`, { action: "fill_secret", ref: pass, value: SECRET, secretHosts: ["dms.example.com"] });
  assert.equal(r.status, 403);

  await call(`/s/${id}/act`, { action: "fill", ref: user, text: "RM_TEST" });
  r = await call(`/s/${id}/act`, { action: "fill_secret", ref: pass, value: SECRET, secretHosts: hosts, field: "password", label: "DMS" });
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.json).includes(SECRET));
  snap = (await call(`/s/${id}/snapshot`)).json;
  assert.ok(!JSON.stringify(snap).includes(SECRET), "snapshot must never contain the password");
  assert.ok(snap.frames[0].elements.some((l) => l.includes('value="••••"')));
  r = await call(`/s/${id}/act`, { action: "click", ref: refFor(snap, /"Login"/) });
  assert.equal(r.json.title, "Showroom Home");

  // Navigation outside the allow-list is refused (direct and via a link).
  r = await call(`/s/${id}/act`, { action: "goto", url: "https://example.org/" });
  assert.equal(r.status, 403);
  snap = (await call(`/s/${id}/snapshot`)).json;
  r = await call(`/s/${id}/act`, { action: "click", ref: refFor(snap, /"Elsewhere"/) });
  assert.match(r.json.note, /was blocked/);
  snap = (await call(`/s/${id}/snapshot`)).json;
  assert.match(snap.url, /127\.0\.0\.1/);

  // A confirm() is dismissed unless the action asked to accept it.
  await call(`/s/${id}/act`, { action: "click", ref: refFor(snap, /"Create Opportunity"/) });
  snap = (await call(`/s/${id}/snapshot`)).json;
  assert.match(snap.frames[0].text, /cancelled/);
  assert.equal(snap.dialogs.at(-1).action, "dismissed");
  await call(`/s/${id}/act`, { action: "click", ref: refFor(snap, /"Create Opportunity"/), acceptDialog: true });
  snap = (await call(`/s/${id}/snapshot`)).json;
  assert.match(snap.frames[0].text, /created/);

  // One button that asks two questions: a single accept covers only the first;
  // the listed wordings cover both, and only on the click that names them.
  const jobCard = async (extra) => {
    await call(`/s/${id}/act`, { action: "click", ref: refFor(snap, /"New Job Card"/), ...extra });
    snap = (await call(`/s/${id}/snapshot`)).json;
    return snap.frames[0].text;
  };
  const both = ["please click on Estimate button", "SR changes are not allowed"];
  assert.match(await jobCard({ acceptDialog: true }), /stopped/);
  assert.match(await jobCard({ dialogTexts: [both[0]] }), /stopped/);
  assert.match(await jobCard({ dialogTexts: both }), /jobcard/);
  assert.match(await jobCard({}), /stopped/);
  assert.match(await jobCard({ dialogTexts: ["e"] }), /stopped/, "a very short text matches nothing");

  // A pick list choice the DMS answers with its contact reminder is kept; any other question is still answered with Cancel.
  for (const [url, ok] of [["/lov", true], ["/lov2", false]]) {
    await call(`/s/${id}/act`, { action: "goto", url: base + url });
    snap = (await call(`/s/${id}/snapshot`)).json;
    r = await call(`/s/${id}/act`, { action: "lov_pick", ref: refFor(snap, /Service_Type/), value: "Accident" });
    if (ok) assert.match(r.json.note, /Chose "Accident".*reminded: "Dear User/s);
    else assert.match(r.json.error, /does not keep it. The DMS asked "Delete the record\?" and it was answered with Cancel/);
  }
  await call(`/s/${id}/act`, { action: "goto", url: `${base}/home` });
  snap = (await call(`/s/${id}/snapshot`)).json;

  // Human takeover: agent actions refused, human actions recorded.
  r = await call(`/s/${id}/control`, { controller: "human" }, "human");
  assert.equal(r.json.controller, "human");
  r = await call(`/s/${id}/act`, { action: "press", key: "Tab" });
  assert.equal(r.status, 409);
  snap = (await call(`/s/${id}/snapshot`)).json;
  r = await call(`/s/${id}/act`, { action: "click", ref: refFor(snap, /"Create Opportunity"/), acceptDialog: true }, "human");
  assert.equal(r.status, 200);
  const rec = (await call(`/s/${id}/recording`)).json.steps;
  assert.match(rec.at(-1).step, /Click button "Create Opportunity"/);
  await call(`/s/${id}/control`, { controller: "agent" }, "human");

  // Screenshot works.
  const shot = await fetch(`${apiBase}/s/${id}/screenshot`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(shot.headers.get("content-type"), "image/jpeg");
  assert.ok((await shot.arrayBuffer()).byteLength > 1000);

  // Recovery: close the browser entirely; reopening restores the signed-in session.
  await call(`/s/${id}/close`, {});
  assert.equal(pool.list().length, 0);
  r = await call(`/s/${id}/open`, {});
  snap = (await call(`/s/${id}/snapshot`)).json;
  assert.equal(snap.title, "Showroom Home", "session cookie and last page restored");

  // Isolation: another agent's profile is signed out.
  await call(`/s/agent-b/open`, { url: `${base}/home`, allowedHosts: hosts });
  snap = (await call(`/s/agent-b/snapshot`)).json;
  assert.equal(snap.title, "Login needed");

  // Reset clears the profile.
  await call(`/s/${id}/reset`, {});
  await call(`/s/${id}/open`, { url: `${base}/home`, allowedHosts: hosts });
  snap = (await call(`/s/${id}/snapshot`)).json;
  assert.equal(snap.title, "Login needed");
  const state = await fs.readFile(path.join(dataDir, id, "tw-state.json"), "utf8").catch(() => "");
  assert.ok(!state.includes(SECRET));

  // Secure re-login after a reset: the login action finds the form, fills both
  // fields from the vault values, submits, and never echoes them.
  await call(`/s/${id}/act`, { action: "goto", url: `${base}/` });
  r = await call(`/s/${id}/act`, { action: "login", username: "RM_TEST", password: SECRET, secretHosts: ["dms.example.com"] });
  assert.equal(r.status, 403);
  r = await call(`/s/${id}/act`, { action: "login", username: "RM_TEST", password: SECRET, secretHosts: hosts, label: "DMS" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(!JSON.stringify(r.json).includes(SECRET));
  assert.equal(r.json.note, "Signed in.");
  assert.equal(r.json.title, "Showroom Home");
  r = await call(`/s/${id}/act`, { action: "login", username: "RM_TEST", password: SECRET, secretHosts: hosts });
  assert.equal(r.status, 400, "no sign-in form on the home page");
  // Field descriptions say what can change data.
  await call(`/s/${id}/act`, { action: "goto", url: `${base}/` });
  snap = (await call(`/s/${id}/snapshot`)).json;
  r = await call(`/s/${id}/describe`, { ref: refFor(snap, /"User ID"/) });
  assert.equal(r.json.editable, true);
  r = await call(`/s/${id}/describe`, { ref: refFor(snap, /"Login"/) });
  assert.equal(r.json.editable, false);
});

test("a ref used before any snapshot tags the page instead of failing", { timeout: 60_000 }, async () => {
  const id = "agent-noshot";
  let r = await call(`/s/${id}/open`, { url: `${base}/`, allowedHosts: ["127.0.0.1"] });
  assert.equal(r.status, 200);
  // No snapshot taken: the first input on a fresh page is ref 0-1.
  r = await call(`/s/${id}/act`, { action: "type", ref: "0-1", text: "RM_TEST" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  // describe + fill_secret on a freshly reloaded page (no snapshot) also work.
  await call(`/s/${id}/act`, { action: "goto", url: `${base}/` });
  r = await call(`/s/${id}/act`, { action: "fill_secret", ref: "0-2", value: SECRET, secretHosts: ["127.0.0.1"] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(!JSON.stringify(r.json).includes(SECRET));
  const snap = (await call(`/s/${id}/snapshot`)).json;
  assert.match(refFor(snap, /text "User ID"/), /^0-1$/);
  // Once the page has refs, an unknown ref is still refused.
  r = await call(`/s/${id}/act`, { action: "click", ref: "0-399" });
  assert.equal(r.status, 400);
  await call(`/s/${id}/close`, {});
});

test("a page that is still rendering returns a 'busy' snapshot instead of hanging", { timeout: 60_000 }, async () => {
  const id = "agent-busy";
  const r = await call(`/s/${id}/open`, { url: `${base}/busy`, allowedHosts: ["127.0.0.1"] });
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 500)); // the page is now blocked for 5 s
  const was = pool.frameTimeoutMs;
  pool.frameTimeoutMs = 800;
  const t0 = Date.now();
  const snap = (await call(`/s/${id}/snapshot`)).json;
  pool.frameTimeoutMs = was;
  assert.ok(Date.now() - t0 < 4000, `took ${Date.now() - t0} ms`);
  assert.match(snap.note, /still busy/);
  assert.deepEqual(snap.busyFrames, [0]);
  await new Promise((res) => setTimeout(res, 5000));
  await call(`/s/${id}/close`, {});
});

// Siebel keeps a session that was not signed off for 15 to 20 minutes and refuses the next sign-in meanwhile.
test("a browser that is signed in to Siebel signs off before it closes", async () => {
  const seen = [];
  const dms = http.createServer((req, res) => { seen.push(req.url); res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Siebel</title>"); });
  await new Promise((r) => dms.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${dms.address().port}/siebel/app/workshop/enu?SWECmd=GotoView`;
  await pool.act("dms-login", "agent", { action: "goto", url, allowedHosts: ["127.0.0.1"] });
  await pool.close("dms-login");
  assert.ok(seen.includes("/siebel/app/workshop/enu?SWECmd=Logoff"));
  dms.close();
});
