// Queue continuity without a person: a pre-check held because the DMS rejected
// the saved login is redone once the login is updated (one sign-in test at a
// time), and an agent that is still signed in is not sent back to the DMS
// start page (which opens a second Siebel session and a Session Warning).
import "./scopedTables.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { LOGIN_REJECTED, loginRetryAllowed, precheckNeedsRefresh } from "../src/watch.js";
import { browserTools, reuseSignedInPage } from "../src/tools/browser.js";

const now = Date.parse("2026-12-21T10:30:00Z");
const ago = (m) => new Date(now - m * 60_000).toISOString();

test("a login-rejected HOLD waits for the login to be updated, then is redone", () => {
  const held = { status: "completed", output: "…\nVERDICT: HOLD - DMS sign-in rejected (SBL-UIF-00272); pre-check could not be done in carsdms", created_at: ago(120), finished_at: ago(119) };
  assert.equal(precheckNeedsRefresh(held, { now }), false, "no update: never retried against the same password");
  assert.equal(precheckNeedsRefresh(held, { now, loginUpdatedAt: Date.parse(ago(200)) }), false, "updated before the failure");
  assert.equal(precheckNeedsRefresh(held, { now, loginUpdatedAt: Date.parse(ago(50)) }), true, "updated after the failure");
  assert.equal(precheckNeedsRefresh(held, { now, loginUpdatedAt: Date.parse(ago(50)), recentCount: 16 }), false, "daily cap");
  for (const v of ["DMS login rejected (SBL-UIF-00272)", "The user ID or password that you entered is incorrect", "sign-in failed"]) assert.match(v, LOGIN_REJECTED);
  // A business hold or a session conflict is unaffected by a login update.
  const business = { ...held, output: "VERDICT: HOLD - someone else's quote is on the opty" };
  assert.equal(precheckNeedsRefresh(business, { now, loginUpdatedAt: Date.parse(ago(50)) }), false);
});

test("a failed task with a login error is redone after the update; an OTP still needs a person", () => {
  const failed = { status: "failed", error: "DMS sign-in failed: wrong password", created_at: ago(90), finished_at: ago(89) };
  assert.equal(precheckNeedsRefresh(failed, { now }), false);
  assert.equal(precheckNeedsRefresh(failed, { now, loginUpdatedAt: Date.parse(ago(10)) }), true);
  const otp = { ...failed, error: "The DMS asked for an OTP at sign-in" };
  assert.equal(precheckNeedsRefresh(otp, { now, loginUpdatedAt: Date.parse(ago(10)) }), false);
});

test("one sign-in test at a time after a login update; stop if it is rejected again", () => {
  assert.equal(loginRetryAllowed([]), true, "nothing tried yet: send one");
  assert.equal(loginRetryAllowed([{ status: "running" }]), false, "wait for the one in progress");
  assert.equal(loginRetryAllowed([{ status: "completed", output: "VERDICT: READY" }]), true, "the new login works: release the rest");
  assert.equal(loginRetryAllowed([{ status: "completed", output: "x\nVERDICT: HOLD - DMS sign-in rejected (SBL-UIF-00272)" }]), false, "rejected again: wait for the next update");
  assert.equal(loginRetryAllowed([{ status: "failed", error: "The user ID or password that you entered is incorrect" }]), false);
});

test("reuseSignedInPage: a start-page request is answered with the signed-in DMS page", () => {
  const signedIn = "https://carsdms.inservices.tatamotors.com/siebel/app/showroom/enu?SWECmd=GotoView&SWEView=TMPC+Quote+Orders+View";
  const start = "https://carsdms.inservices.tatamotors.com/siebel/app/showroom/enu";
  assert.equal(reuseSignedInPage(signedIn, "https://carsdms.inservices.tatamotors.com"), true);
  assert.equal(reuseSignedInPage(signedIn, "https://carsdms.inservices.tatamotors.com/showroom"), true);
  assert.equal(reuseSignedInPage(signedIn, `${start}?SWECmd=Start`), true);
  assert.equal(reuseSignedInPage(signedIn, undefined, start), true, "no URL: the agent's start page");
  assert.equal(reuseSignedInPage(signedIn, `${start}?SWECmd=GotoView&SWEView=All+Opportunities`), false, "a specific view is opened as asked");
  assert.equal(reuseSignedInPage(signedIn, "https://evcarsdms.inservices.tatamotors.com"), false, "another site");
  assert.equal(reuseSignedInPage(`${start}?SWECmd=Logoff&SWETS=1`, start), false, "signed out: load the start page");
  assert.equal(reuseSignedInPage(`${start}?SWECmd=Start`, start), false, "the login page");
  assert.equal(reuseSignedInPage("about:blank", start), false);
  assert.equal(reuseSignedInPage("", start), false);
});

const AGENT = {
  id: "0bf00000-0000-4000-8000-000000000001", name: "Booking PV Jagatpura",
  access: { operations: ["read", "browser_act"], browser: { allowed_hosts: ["carsdms.inservices.tatamotors.com"], start_url: "https://carsdms.inservices.tatamotors.com/siebel/app/showroom/enu" } },
};
const CFG = { env: { AI_OS_BROWSER_URL: "http://browser-host:7400", BROWSER_HOST_TOKEN: "x".repeat(32) } };
function client(status) {
  const calls = [];
  return { calls, factory: () => ({
    open: async (_id, o) => { calls.push(o); return { url: o.url, title: "Siebel" }; },
    status: async () => status,
    snapshot: async () => ({ url: "u", title: "t", frames: [] }),
  }) };
}

test("browser_open does not reload the DMS start page while the agent is still signed in", async () => {
  const signedIn = { open: true, controller: "agent", url: "https://carsdms.inservices.tatamotors.com/siebel/app/showroom/enu?SWECmd=GotoView&SWEView=TMPC+Quote+Orders+View" };
  const c = client(signedIn);
  const open = browserTools({ agent: AGENT, cfg: CFG, store: {}, clientFactory: c.factory }).find((t) => t.name === "browser_open");
  const r = await open.execute({ url: "https://carsdms.inservices.tatamotors.com" });
  assert.equal(c.calls.length, 0, "no navigation");
  assert.match(r.content, /still signed in/);
  assert.match(r.content, /TMPC\+Quote\+Orders\+View/);

  // Signed out, a person in control, or a specific view: the page is opened as asked.
  for (const st of [{ ...signedIn, url: "https://carsdms.inservices.tatamotors.com/siebel/app/showroom/enu?SWECmd=Logoff" }, { ...signedIn, controller: "human" }, { open: false }]) {
    const c2 = client(st);
    const o2 = browserTools({ agent: AGENT, cfg: CFG, store: {}, clientFactory: c2.factory }).find((t) => t.name === "browser_open");
    await o2.execute({ url: "https://carsdms.inservices.tatamotors.com" });
    assert.equal(c2.calls.length, 1);
  }
  const c3 = client(signedIn);
  const o3 = browserTools({ agent: AGENT, cfg: CFG, store: {}, clientFactory: c3.factory }).find((t) => t.name === "browser_open");
  await o3.execute({ url: "https://carsdms.inservices.tatamotors.com/siebel/app/showroom/enu?SWECmd=GotoView&SWEView=All+Opportunities" });
  assert.equal(c3.calls.length, 1);
});

test("watcher: after the saved login is updated, held rows are redone one sign-in test at a time", async () => {
  const { createFakeDb } = await import("./fakeDb.js");
  const { createQueueWatcher } = await import("../src/watch.js");
  const { createMemoryStore } = await import("./memoryStore.js");
  const agent = {
    id: "0bf00000-0000-4000-8000-000000000001", name: "Booking PV Jagatpura", status: "active",
    access: {
      operations: ["read"], browser: { allowed_hosts: ["carsdms.inservices.tatamotors.com"], credentials: ["tata-pv-dms-jagatpura"], login: { credential: "tata-pv-dms-jagatpura" } },
      data_scopes: [{ name: "pv_booking_queue", table: "booking_temp", columns: ["id", "crm_opty_id", "child_vc", "crm_so_no"], filters: [{ column: "ev_pv", op: "eq", value: "PV" }, { column: "crm_so_no", op: "empty" }] }],
      workflow_authorization: { enabled: true, scope: "pv_booking_queue", automation: { enabled: true, hours: { tz: "Asia/Kolkata" } } },
      watch: [{ scope: "pv_booking_queue", fingerprint_columns: ["crm_opty_id", "child_vc"], subject_column: "crm_opty_id", subject_prefix: "opty" }],
    },
  };
  const db = createFakeDb({
    booking_temp: [{ id: 8625, ev_pv: "PV", crm_so_no: null, crm_opty_id: "5-9XILBJKN", child_vc: "A" }, { id: 8626, ev_pv: "PV", crm_so_no: null, crm_opty_id: "5-9XILBJM5", child_vc: "B" }],
    ai_os_tasks: [], ai_os_queue_holds: [], ai_os_live_approvals: [],
    ai_os_credentials: [{ name: "tata-pv-dms-jagatpura", updated_at: new Date(Date.now() - 600 * 60_000).toISOString() }],
  }, { unique: { ai_os_watch_seen: "agent_id,scope,row_key,fingerprint" } });
  db.rpc = async (name) => ({ data: name === "ai_os_within_hours" ? true : null, error: null });
  const store = createMemoryStore({ agents: [agent], client: db });
  const w = createQueueWatcher({ store, env: {}, log: { warn() {} } });
  await w.tick();
  assert.equal(db.tables.ai_os_tasks.length, 2, "both rows pre-checked");
  const held = new Date(Date.now() - 120 * 60_000).toISOString();
  for (const t of db.tables.ai_os_tasks) Object.assign(t, { status: "completed", output: "VERDICT: HOLD - DMS sign-in rejected (SBL-UIF-00272)", created_at: held, finished_at: held });

  // Nobody has updated the login: nothing is retried, however long it waits.
  assert.equal((await w.tick()).refreshed || 0, 0);
  assert.equal(db.tables.ai_os_tasks.length, 2);

  // A person updates the login: exactly one pre-check is sent as the sign-in test.
  db.tables.ai_os_credentials[0].updated_at = new Date(Date.now() - 60_000).toISOString();
  assert.equal((await w.tick()).refreshed, 1);
  assert.equal(db.tables.ai_os_tasks.length, 3);
  assert.equal((await w.tick()).refreshed || 0, 0, "the rest wait while the test runs");
  assert.equal(db.tables.ai_os_tasks.length, 3);
  assert.ok(store._s.activity.some((a) => a.action === "queue.precheck_refreshed" && /login has since been updated/.test(a.summary)));

  // Rejected again: nothing more until the next update.
  Object.assign(db.tables.ai_os_tasks[2], { status: "completed", output: "VERDICT: HOLD - DMS login rejected (SBL-UIF-00272)", finished_at: new Date().toISOString() });
  assert.equal((await w.tick()).refreshed || 0, 0);
  assert.equal(db.tables.ai_os_tasks.length, 3);

  // Updated again and this time it works: the other held row is redone too.
  db.tables.ai_os_credentials[0].updated_at = new Date(Date.now() + 1000).toISOString();
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await w.tick()).refreshed, 1);
  Object.assign(db.tables.ai_os_tasks[3], { status: "completed", output: "VERDICT: READY", finished_at: new Date().toISOString() });
  assert.equal((await w.tick()).refreshed, 1);
  const keys = db.tables.ai_os_tasks.slice(3).map((t) => t.input.watch.row_key).sort();
  assert.deepEqual(keys, ["8625", "8626"]);
});
