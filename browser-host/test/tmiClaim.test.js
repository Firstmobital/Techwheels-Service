// The AI employee's filing tool (agent-server file_tmi_claim, DBL-0311) against a
// stand-in of the TMIBASL claim pages: hidden dropdowns, lists that load late,
// calendars that blank a typed value, and a submit that must happen at most once.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { BrowserPool } from "../src/pool.js";
import { listedClaims, parseElement, tmiClaimTask, tmiClaimTool } from "../../agent-server/src/tools/tmiClaim.js";

const LIST = "/Claim/ClaimNotificationListing/CLaimNotification";
const portal = {};
const reset = (o = {}) => Object.assign(portal, { loggedIn: true, rows: [["P/900/1", "HCGTMINCLM000001", "Jun 15 2026 11:00AM"]], submits: [], answer: "ok", reg: "RJ14XX0001", cities: ["JAIPUR", "AJMER"], keepTime: true, notifyLinks: 1 }, o);

const login = `<title>login</title><input name="user"><input type="password" name="pw"><input name="captcha"><button>Login</button>`;
const list = (q, msg) => `<title>list</title><p>${msg || ""}</p><form><input name="Policy_No"><input type="button" name="btnsave" value="Search" onclick="setTimeout(()=>location.search='?q='+encodeURIComponent(document.querySelector('[name=Policy_No]').value),300)"></form>
<table>${[...(q === "P/900/1" ? Array(portal.notifyLinks).fill([q, "NOT NOTIFIED -", ""]) : []), ...portal.rows.filter((r) => !q || r[0] === q)].map((r) => `<tr><td>${r[1].startsWith("NOT") ? '<a href="/Claim/form">NOTIFY CLAIM</a>' : ""}</td><td>A NAME</td><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td><td>X INSURANCE</td></tr>`).join("")}</table>`;
const sel = (n, opts, chosen) => `<select name="${n}">${opts.map((o) => `<option${o === chosen ? " selected" : ""}>${o}</option>`).join("")}</select>`;
const radio = (n) => `<label><input type="radio" name="${n}" value="1">Yes</label><label><input type="radio" name="${n}" value="0">No</label>`;
const form = () => `<title>form</title><p>Policy No P/900/1 Registration ${portal.reg}</p><form method="post" action="/Claim/submit">
${sel("NatureOfAccident", ["--Select--", "Partial Loss", "Total Loss"])}${radio("ISTHIRD_PARTY_LOSS")}
<select name="ACC_STATE"><option>--Select--</option><option>RAJASTHAN</option></select><select name="ACC_CITY"><option>Select</option></select>
<input name="ACC_PLACE"><input id="d" name="D" placeholder="DD/MM/YYYY"><input id="t" name="T" placeholder="HH:MM"><select name="strAccPinCode"><option>Select</option></select>
<textarea name="ACC_REMARKS"></textarea>${radio("IS_VEHICLE_PARKED")}
<label><input type="checkbox" name="FRONT">Front</label>${["FRONTLEFT", "FRONTRIGHT", "REAR", "REARLEFT", "REARRIGHT", "ROOF"].map((x) => `<input type="checkbox" name="${x}"${x === "ROOF" ? " checked" : ""}>`).join("")}
${sel("CLAIM_INTIMATED_BY", ["--Select--", "Owner", "Representative"])}<input name="INTIMATOR_NAME"><input name="INTIMATOR_MOB_NO"><input name="DRIVER_NAME">
${sel("WorkshopID", ["Select workshop", "77"], "77")}<input name="DealerContactNo" value="9000000009"><input name="DealerEmail" value="a@b.in">${sel("intFKICOfcId", ["Select Office", "XINS"])}
<input type="button" name="btnPartialsave" value="Save"><input type="submit" name="btnsave" value="Submit"></form>
<script>
const f=document.forms[0], later=(el,list)=>setTimeout(()=>{el.innerHTML='<option>Select</option>'+list.map(x=>'<option>'+x+'</option>').join('')},500);
f.ACC_STATE.onchange=()=>later(f.ACC_CITY,${JSON.stringify(portal.cities)}); f.ACC_CITY.onchange=()=>later(f.strAccPinCode,["302001","302029"]);
let known=false, open=false;
d.onkeydown=(e)=>{ if(e.key!=="Tab") known=true; }; d.onblur=()=>{ if(!known) d.value=""; known=false; };
t.onfocus=()=>{open=true}; t.onkeydown=(e)=>{ if(e.key==="Escape") open=false; }; t.onblur=()=>{ if(open||${!portal.keepTime}) t.value="09:09"; };
</script>`;

let site, base, dataDir, pool;
const id = "agent-t";
before(async () => {
  site = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const send = (html, code = 200, h = {}) => { res.writeHead(code, { "content-type": "text/html", ...h }); res.end(html); };
    if (!portal.loggedIn) return u.pathname === "/" ? send(login) : send("", 302, { location: "/" });
    if (u.pathname === LIST) { const m = portal.message; portal.message = ""; return send(list(u.searchParams.get("q"), m)); }
    if (u.pathname === "/Claim/form") return send(form());
    if (u.pathname === "/Claim/submit") {
      let body = "";
      req.on("data", (c) => { body += c; }).on("end", () => {
        portal.submits.push(Object.fromEntries(new URLSearchParams(body)));
        portal.rows.push(["P/OTHER", "HCGTMINCLM000555", "Dec 25 2026 1:00PM"]);
        if (portal.answer !== "error") portal.rows.push(["P/900/1", "HCGTMINCLM000900", "Dec 25 2026 6:16PM"]);
        if (portal.answer === "ok") portal.message = "Notification Request Submitted Successfully. Notification No. - HCGTMINCLM000900";
        send("", 302, { location: LIST });
      });
      return;
    }
    send("?", 404);
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${site.address().port}`;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "bht-"));
  pool = new BrowserPool({ chromium, dataDir, executablePath: process.env.BROWSER_EXECUTABLE });
});
after(async () => { await pool.close(id); site.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

const details = { accident_date: "2026-12-21", accident_time: "18:30", state: "RAJASTHAN", city: "JAIPUR", pincode: "302029", place: "TEST PULIA", description: "Front vehicle braked and our car touched it and then a second car touched ours", driver_name: "TEST DRIVER", damage: ["front", "rear"], loss: "partial", third_party: "no" };
const branch = { workshop: "77", contact: "9000000001", email: "a@b.in", intimator_name: "TEST PERSON", intimator_mobile: "9000000002" };

async function file(o = {}) {
  const log = { finish: null, ledger: [], filled: [] };
  const agent = { id, name: "T", access: { tmi_claims: true, operations: ["browser_act"], browser: { allowed_hosts: ["127.0.0.1"], start_url: `${base}/`, credentials: ["c"], login: { credential: "c" } } } };
  const store = {
    client: { rpc: async (fn, a) => {
      if (fn.endsWith("_job")) return { data: o.job || { ok: true, card_id: 5, reg_number: "RJ14XX0001", policy_no: "P/900/1", details: { ...details, ...o.details }, branch } };
      log.finish = a; return { data: { ok: true, outcome: a.p_outcome, saved: true } };
    } },
    credentialForAgent: async () => ({ username: "u1", secret: "s1", allowed_hosts: ["127.0.0.1"] }),
    txnStart: async (r) => { if (o.already) return null; log.ledger.push(["started", r.subject, r.kind]); return { id: 1 }; },
    txnFinish: async (_, status) => { log.ledger.push([status]); },
  };
  const clientFactory = () => ({
    act: async (i, b) => { if (b.action === "fill_secret") log.filled.push(b.value); if (o.busy) throw Object.assign(new Error("person"), { status: 409 }); return pool.act(i, "agent", b); },
    snapshot: (i) => pool.snapshot(i),
  });
  const tool = tmiClaimTool({ agent, store, clientFactory, wait: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 250))),
    cfg: { env: { AI_OS_BROWSER_URL: "http://127.0.0.1:1", BROWSER_HOST_TOKEN: "x".repeat(40) } }, task: { id: "t1", input: { tmi_card_id: 5 } } });
  log.answer = await tool.execute({});
  return log;
}

test("files the claim once, with exactly the car's details, and returns the portal's number", { timeout: 90_000 }, async () => {
  reset();
  const r = await file();
  assert.equal(r.finish.p_outcome, "filed", JSON.stringify(r));
  assert.equal(r.finish.p_claim_no, "HCGTMINCLM000900");
  assert.deepEqual(r.ledger, [["started", "tmi-card:5", "claim_notification"], ["done"]]);
  assert.equal(portal.submits.length, 1);
  const { btnsave, ...sent } = portal.submits[0];
  assert.deepEqual(sent, { NatureOfAccident: "Partial Loss", ISTHIRD_PARTY_LOSS: "0", ACC_STATE: "RAJASTHAN", ACC_CITY: "JAIPUR", ACC_PLACE: "TEST PULIA", D: "21/12/2026", T: "18:30", strAccPinCode: "302029",
    ACC_REMARKS: details.description, IS_VEHICLE_PARKED: "0", FRONT: "on", REAR: "on", CLAIM_INTIMATED_BY: "Representative", INTIMATOR_NAME: "TEST PERSON", INTIMATOR_MOB_NO: "9000000002", DRIVER_NAME: "TEST DRIVER",
    WorkshopID: "77", DealerContactNo: "9000000001", DealerEmail: "a@b.in", intFKICOfcId: "XINS" });
});

test("no success message: the number is taken from this policy's row, never from another car's", { timeout: 90_000 }, async () => {
  reset({ answer: "silent" });
  assert.equal((await file()).finish.p_claim_no, "HCGTMINCLM000900");
  reset({ answer: "error" });
  const r = await file();
  assert.deepEqual([r.finish.p_outcome, r.finish.p_claim_no, r.ledger.at(-1)[0], portal.submits.length], ["unsure", null, "unknown", 1]);
});

test("stops before Submit whenever something does not fit", { timeout: 110_000 }, async () => {
  for (const [name, world, o, outcome, says] of [
    ["claim already there", { rows: [["P/900/1", "HCGTMINCLM000002", "Dec 22 2026 9:00AM"]] }, {}, "stopped", /already shows claim HCGTMINCLM000002 of 22\/12\/2026/],
    ["two open rows", { notifyLinks: 2 }, {}, "stopped", /2 "Notify Claim"/],
    ["other car on the form", { reg: "RJ14XX0002" }, {}, "stopped", /does not show/],
    ["city not in the list", { cities: ["AJMER"] }, {}, "stopped", /JAIPUR/],
    ["a field did not keep its value", { keepTime: false }, {}, "stopped", /time/],
    ["policy unknown", {}, { job: { ok: true, reg_number: "RJ14XX0001", policy_no: "P/1", details, branch } }, "stopped", /not found/],
    ["database says no", {}, { job: { ok: false, error: "switched off" } }, "stopped", /switched off/],
    ["submitted before", {}, { already: true }, "unsure", /already pressed/],
    ["a person uses the browser", {}, { busy: true }, "busy", /person/],
  ]) {
    reset(world);
    const r = await file(o);
    assert.equal(r.finish.p_outcome, outcome, `${name}: ${JSON.stringify(r)}`);
    assert.match(r.finish.p_note, says, name);
    assert.equal(portal.submits.length, 0, name);
  }
});

test("signed out: fills user name and password, leaves the captcha to a person", { timeout: 60_000 }, async () => {
  reset({ loggedIn: false });
  const r = await file();
  assert.equal(r.finish.p_outcome, "login");
  assert.deepEqual(r.filled, ["u1", "s1"]);
  assert.ok(!JSON.stringify([r.answer, r.finish]).includes("s1"));
  assert.equal(await pool.sessions.get(id).page.inputValue("[name=captcha]"), "");
});

test("helpers", () => {
  assert.deepEqual(parseElement('[0-14] radio "No (X)" value="0" (checked)'), { ref: "0-14", role: "radio", name: "No (X)", value: "0", flags: ["checked"], choices: "" });
  assert.deepEqual(listedClaims("P1 HCGTMINCLM000003 Jun 15 2026 11:00AM P1 HCGTMINCLM000004"), [{ no: "HCGTMINCLM000003", day: "2026-06-15" }, { no: "HCGTMINCLM000004", day: null }]);
  assert.equal(tmiClaimTask({ access: {} }, { input: { tmi_card_id: 5 } }), null);
});
