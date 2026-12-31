// One DMS session per login, whatever the employee, the provider or the way the last run ended. The stand-in below is
// the browser host plus a Siebel that allows ONE session per login and counts every Session Warning.
import "./scopedTables.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTask } from "../src/harness.js";
import { endDmsSessions, endedCleanly, forgetRefused, noteClick, noteEdit, noteTyped } from "../src/dmsLogin.js";
import { createMemoryStore, makeAgent } from "./memoryStore.js";

const HOST = "carsdms.example";
const START = `https://${HOST}/siebel/app/workshop/enu?SWECmd=Start`;
const ENV = { AI_OS_BROWSER_URL: "http://browser-host:7400", BROWSER_HOST_TOKEN: "x".repeat(32) };

function dms() {
  const d = { live: {}, warnings: 0, logins: 0, logoffs: 0, max: 0, browsers: {}, refuse: false, logoffFails: 0, log: [] };
  const b = (id) => (d.browsers[id] ||= { open: false, signedIn: false, controller: "agent", url: "about:blank" });
  d.client = {
    status: async (id) => ({ ...b(id) }),
    open: async (id, o) => { b(id).open = true; if (o?.url) return d.client.act(id, { action: "goto", url: o.url }); return {}; },
    snapshot: async (id) => ({ url: b(id).url, title: "Siebel", frames: [] }),
    describe: async () => ({ name: "Remarks" }),
    act: async (id, a) => {
      const x = b(id); x.open = true;
      if (x.controller === "human") throw Object.assign(new Error("A person has taken control"), { status: 409 });
      const cmd = /SWECmd=(\w+)/.exec(a.url || "")?.[1];
      d.log.push(`${id}:${a.action}${cmd ? `:${cmd}` : ""}`);
      if (a.action === "goto" && cmd === "Logoff") {
        if (d.logoffFails > 0) { d.logoffFails--; throw Object.assign(new Error("The DMS sign-out could not be confirmed"), { status: 502 }); }
        if (d.live[id] === "ours") delete d.live[id];
        d.logoffs++; x.signedIn = false; x.url = a.url;
        return { data: { signedOut: true } };
      }
      if (a.action === "goto" && cmd === "Start") { if (x.signedIn) return { data: { signedIn: true } }; x.url = a.url; return {}; }
      if (a.action === "login") {
        d.logins++;
        if (d.refuse) return { note: "a password field is still showing", data: { signedIn: false, sessionWarning: false } };
        x.signedIn = true;
        if (d.live[id]) { d.warnings++; return { data: { signedIn: false, sessionWarning: true } }; }
        d.live[id] = "ours"; x.url = START.replace("Start", "GotoView");
        return { data: { signedIn: true, sessionWarning: false } };
      }
      return {};
    },
  };
  return d;
}
const employee = (over = {}, cred = "pv-login") => makeAgent({
  provider: "Claude Code", execution_environment: "agent_host", tools: ["browser"],
  access: { branches: [], modules: [], operations: ["read"], browser: { allowed_hosts: [HOST], credentials: [cred], login: { credential: cred }, start_url: START } }, ...over,
});
const job = (agent, over = {}) => ({ id: crypto.randomUUID(), agent_id: agent.id, title: "t", instruction: "do it", kind: "manual", status: "running", runner_id: "r1", attempts: 1, max_attempts: 3, priority: 0, input: {}, created_at: new Date().toISOString(), ...over });
function setup({ agents, tasks, site = dms(), ai }) {
  const store = createMemoryStore({ agents, tasks });
  store.credentialForAgent = async (name, agentId) => { assert.match(agentId, /^[0-9a-f-]{36}$/); return { username: "u", secret: "s", allowed_hosts: [HOST] }; };
  const seen = [];
  const adapter = { complete: async (req) => { const n = seen.push({ signedIn: Object.values(site.browsers).some((x) => x.signedIn), sessions: Object.keys(site.live).length, req: JSON.stringify(req) }); site.max = Math.max(site.max, Object.keys(site.live).length); return { toolCalls: [], stop: "end", model: "m", usage: { input_tokens: 1, output_tokens: 1 }, ...(ai ? await ai(n, req) : { text: "Done.\n\nRESULT: OPENED\nSIGNED_OUT: yes" }) }; } };
  const deps = { store, cfg: { runnerId: "r1", env: ENV }, cliAdapter: adapter, adapters: { claude: adapter }, browserClientFactory: () => site.client, wait: async () => {}, dmsLingerMs: 40 };
  return { store, deps, site, seen, one: (id) => store._s.tasks.find((t) => t.id === id), acts: () => store._s.activity.map((a) => a.action) };
}
const run = async (w, t) => runTask(structuredClone(w.one(t.id)), w.deps);
const free = (w) => { assert.deepEqual(w.site.live, {}, "a DMS session was left open"); assert.deepEqual(w.store._s.dmsLeases || {}, {}, "the login is still reserved"); };

for (const provider of ["Claude Code", "Cursor", "OpenAI Codex"]) {
  test(`same session steps with ${provider}: signed in before the AI starts, proven sign-out after`, async () => {
    const a = employee({ provider }), t = job(a), w = setup({ agents: [a], tasks: [t] });
    await run(w, t);
    assert.equal(w.one(t.id).status, "completed", w.one(t.id).error);
    assert.equal(w.seen[0].signedIn, true);
    assert.deepEqual(w.site.log, ["pv-login:goto:Start", "pv-login:login", "pv-login:goto:Logoff"]);
    assert.match(w.one(t.id).output, /SIGNED_OUT: by the system/); // not the AI's own claim
    assert.ok(w.acts().includes("dms.signed_out"));
    free(w);
  });
}

test("handover: another employee never gets the open session; sign-out is proven before the next sign-in", async () => {
  const a = employee({ provider: "Claude Code" }), b = employee({ provider: "Cursor" });
  const a1 = job(a), a2 = job(a), b1 = job(b), w = setup({ agents: [a, b], tasks: [a1, a2, b1] });
  await Promise.all([a1, a2, b1].map((t) => run(w, t)));
  assert.deepEqual([a1, a2, b1].map((t) => w.one(t.id).status), ["completed", "completed", "completed"]);
  assert.deepEqual(w.site.log.map((x) => x.split(":").slice(1).join(":")), ["goto:Start", "login", "goto:Logoff", "goto:Start", "login", "goto:Logoff"], "A twice in one session, then B in its own");
  assert.deepEqual([w.site.warnings, w.site.max, w.acts().filter((x) => x === "dms.session_continued").length], [0, 1, 1]);
  free(w);
});

test("handover waits when the sign-out of the employee before cannot be proven", async () => {
  const a = employee(), b = employee(), a1 = job(a), b1 = job(b);
  const w = setup({ agents: [a, b], tasks: [a1, job(a, { status: "queued", runner_id: null }), b1] });
  w.deps.dmsLingerMs = 60_000;
  await run(w, a1);
  w.site.logoffFails = 2;
  await run(w, b1);
  assert.deepEqual([w.one(b1.id).status, w.seen.length, w.site.logins], ["queued", 1, 1], "B did not start and did not sign in");
  assert.ok(w.site.live["pv-login"]);
});

test("a queued task continues in the open session; if it never comes, the session is still signed out", async () => {
  const a = employee(), first = job(a), next = job(a, { status: "queued", runner_id: null });
  const w = setup({ agents: [a], tasks: [first, next] });
  await run(w, first);
  assert.equal(w.site.logoffs, 0);
  assert.ok(w.store._s.dmsLeases["pv-login"], "still reserved while it waits");
  Object.assign(w.one(next.id), { status: "running", runner_id: "r1" });
  await run(w, next);
  assert.deepEqual([w.site.logins, w.site.logoffs], [1, 1]);
  free(w);
  const t3 = job(a); w.store._s.tasks.push(t3, job(a, { status: "queued", runner_id: null }));
  await run(w, t3);
  await new Promise((r) => { setTimeout(r, 90); });
  free(w);
});

test("server stop signs out a session kept for a next task", async () => {
  const a = employee(), t = job(a), w = setup({ agents: [a], tasks: [t, job(a, { status: "queued", runner_id: null })] });
  w.deps.dmsLingerMs = 60_000;
  await run(w, t);
  assert.ok(w.site.live["pv-login"]);
  await endDmsSessions();
  free(w);
});

test("a run that fails does not hand its page on", async () => {
  const a = employee(), t1 = job(a), t2 = job(a);
  const w = setup({ agents: [a], tasks: [t1, t2], ai: (n) => { if (n === 1) throw new Error("the AI broke off"); return { text: "ok" }; } });
  await Promise.all([run(w, t1), run(w, t2)]);
  assert.deepEqual([w.site.logins, w.site.logoffs, w.site.warnings], [2, 2, 0]);
  free(w);
});

test("interrupted run: the old session is ended first, and the AI is told to search before it creates", async () => {
  const a = employee(), t = job(a, { state: { transcript: [{ role: "user", content: "do it" }], turns: 1, spent: 0 } });
  const w = setup({ agents: [a], tasks: [t] });
  w.site.live["pv-login"] = "ours";
  w.site.browsers["pv-login"] = { open: true, signedIn: true, controller: "agent", url: START };
  await run(w, t);
  assert.deepEqual(w.site.log.slice(0, 3), ["pv-login:goto:Logoff", "pv-login:goto:Start", "pv-login:login"]);
  assert.equal(w.site.warnings, 0);
  assert.match(w.seen[0].req, /interrupted and continues now in a NEW DMS session/);
  free(w);
});

test("another AI server holds the login: back to the queue, nothing opened, not counted as a try", async () => {
  const a = employee(), t = job(a), w = setup({ agents: [a], tasks: [t] });
  await w.store.leaseDmsLogin("pv-login", "other", a.id, null, 300);
  await run(w, t);
  const x = w.one(t.id);
  assert.deepEqual([x.status, x.attempts, w.site.log.length, w.seen.length], ["queued", 0, 0, 0]);
  assert.ok(Date.parse(x.not_before) > Date.now());
  assert.equal(w.store._s.dmsLeases["pv-login"].owner, "other");
  assert.equal(x.state.deferrals, 1);
  Object.assign(x, { status: "running", runner_id: "r1", state: { deferrals: 10 } });
  await run(w, t);
  assert.equal(w.one(t.id).status, "failed", "after about five hours a person hears about it");
});

test("a person is signed in: their session is left alone; a job card task waits, the AI is not started", async () => {
  const a = employee(), t = job(a, { input: { subject: "pv-jc:1" } }), w = setup({ agents: [a], tasks: [t] });
  w.site.live["pv-login"] = "person";
  await run(w, t);
  assert.match(w.one(t.id).output, /^RESULT: WAITING$/m);
  assert.match(w.one(t.id).output, /outside AI OS/);
  assert.deepEqual([w.site.live["pv-login"], w.seen.length], ["person", 0]);
  const u = job(a); w.store._s.tasks.push(u);
  await run(w, u);
  assert.equal(w.one(u.id).status, "queued");
});

test("a person has taken control of the browser: nothing is touched", async () => {
  const a = employee(), t = job(a), w = setup({ agents: [a], tasks: [t] });
  w.site.browsers["pv-login"] = { open: true, signedIn: true, controller: "human", url: START };
  await run(w, t);
  assert.deepEqual([w.one(t.id).status, w.site.log], ["queued", []]);
});

test("a refused password is tried once only", async () => {
  const a = employee(), t = job(a, { input: { subject: "ev-jc:1" } }), w = setup({ agents: [a], tasks: [t] });
  w.site.refuse = true;
  await run(w, t);
  assert.equal(w.site.logins, 1);
  assert.match(w.one(t.id).output, /^RESULT: HOLD$/m);
  const u = job(a); w.store._s.tasks.push(u);
  await run(w, u);
  assert.deepEqual([w.site.logins, w.one(u.id).status], [1, "failed"], "the next task does not try it again at once");
  forgetRefused();
});

test("sign-out not proven: tried again, and the login is not given back until it is", async () => {
  const a = employee(), t = job(a), w = setup({ agents: [a], tasks: [t] });
  w.site.logoffFails = 1;
  await run(w, t);
  free(w);
  const u = job(a); w.store._s.tasks.push(u); w.site.logoffFails = 2;
  await run(w, u);
  assert.equal(w.one(u.id).status, "completed");
  assert.ok(w.acts().includes("dms.sign_out_failed"));
  assert.ok(w.store._s.dmsLeases["pv-login"], "still reserved");
  w.store._s.dmsLeases["pv-login"].expires = 0; // five minutes later
  const v = job(a); w.store._s.tasks.push(v);
  await run(w, v);
  assert.equal(w.site.warnings, 0, "what was left is ended before the next sign-in");
  free(w);
});

test("PV and EV logins do not wait for each other", async () => {
  const a = employee(), b = employee({}, "ev-login"), ta = job(a), tb = job(b);
  let both = 0;
  const w = setup({ agents: [a, b], tasks: [ta, tb], ai: async () => { both++; for (let i = 0; i < 50 && both < 2; i++) await new Promise((r) => { setTimeout(r, 5); }); assert.equal(both, 2); return { text: "ok" }; } });
  await Promise.all([run(w, ta), run(w, tb)]);
  assert.equal(w.site.max, 2);
  free(w);
});

test("a portal that is not Siebel gets no Logoff address", async () => {
  const a = employee(); a.access.browser.start_url = `https://${HOST}/`;
  const t = job(a), w = setup({ agents: [a], tasks: [t] });
  await run(w, t);
  assert.deepEqual([w.one(t.id).status, w.site.log], ["completed", []]);
});

test("server stop: a running task is finished, not cut off, and its DMS session is signed out", async () => {
  const { createServer } = await import("../src/index.js");
  const a = employee({ execution_environment: "techwheels_runner" }), t = job(a, { status: "queued", runner_id: null });
  let go, started;
  const hold = new Promise((r) => { go = r; }), begun = new Promise((r) => { started = r; });
  const w = setup({ agents: [a], tasks: [t], ai: async () => { started(); await hold; return { text: "Done." }; } });
  const server = createServer({ runnerId: "r1", runnerKind: "server", environments: ["techwheels_runner"], concurrency: 2, pollMs: 20, heartbeatMs: 1000, schedulerMs: 60_000, staleSeconds: 120, env: { ...ENV, AI_OS_DRAIN_SECONDS: "30" } }, w.store, { adapters: w.deps.adapters });
  Object.assign(server.deps, { browserClientFactory: () => w.site.client, wait: async () => {} });
  await server.start();
  await begun;
  const stopped = server.stop();
  await new Promise((r) => { setTimeout(r, 60); });
  assert.equal(w.one(t.id).status, "running");
  assert.ok(w.site.live["pv-login"]);
  go();
  await stopped;
  assert.equal(w.one(t.id).status, "completed");
  free(w);
});

test("a search is not a change: the next task goes on in the session; a real change still counts", () => {
  const ok = (id) => endedCleanly({ id, status: "completed", output: "CHECK DONE" });
  const click = (id, tag, name) => noteClick(id, { tag, name });
  noteTyped("s1"); click("s1", "input", "SR Date"); noteTyped("s1"); click("s1", "button", "Search:Go"); click("s1", "a", "SR-1");
  assert.equal(ok("s1"), true, "the search form");
  click("s2", "button", "Service Requests:Query"); click("s2", "td", ""); noteTyped("s2"); click("s2", "button", "Service Requests:Go");
  assert.equal(ok("s2"), true, "the search row of a list");
  noteTyped("s3"); click("s3", "button", "Service Requests:Query"); noteTyped("s3"); click("s3", "button", "Service Requests:Go");
  assert.equal(ok("s3"), false, "typed on a record before the search");
  noteEdit("s4"); noteTyped("s4"); click("s4", "button", "Service Requests:Go");
  assert.equal(ok("s4"), false, "a new row is a change");
  noteTyped("s5");
  assert.equal(ok("s5"), false, "typed, and nothing after it");
  noteTyped("s6"); click("s6", "li", "Job Card");
  assert.equal(ok("s6"), false, "typed, then went on");
});
