// The EV estimate employee's look-ups (DBL-0329): fixed DMS steps, view only, always signed out, no guessed numbers.
// The fake DMS answers with the element lines the browser host gave on the real pages (28 Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { evEstimateTools, jobRows, rateRows } from "../src/tools/evEstimate.js";
import { buildToolset } from "../src/tools/index.js";
import { parseElement } from "../src/tools/tmiClaim.js";

const HOST = "evcarsdms.inservices.tatamotors.com";
const START = `https://${HOST}/siebel/app/workshop/enu?SWECmd=Start`;
const agent = { id: "ev", name: "EV Estimate", access: { ev_estimate: true, operations: ["read"], browser: { allowed_hosts: [HOST], start_url: START, credentials: ["c"], login: { credential: "c" } } } };
const CHASSIS = "MAT999001AAAA0001";
const task = { id: "t-1", input: { bodyshop_estimate_id: 7, chassis: CHASSIS } };
const cfg = { env: { AI_OS_BROWSER_URL: "http://host", BROWSER_HOST_TOKEN: "x" } };

const row = (n, code, desc, hrs, family = "Tiago EV", status = "Active") => {
  const e = (f) => `${n}_s_2_l_${f}`;
  return [code, desc, e("TM_Billing_Category"), hrs, hrs, e("TM_Parts_Estimate"), "Labour", family, status, e("TM_Aggregate"), "Labour", "1", "Unchecked", "Unchecked", "Unchecked", e("TM_Deputation_Charges"), e("TM_Incidental_Charges"), "998714", "Unchecked", "N"];
};
const RATES = ["AMC-PCBU", "Rs.465.00", "Rs.0.00", "INSURANCE-PCBU", "Rs.750.00", "Rs.1.00", "PAID-PCBU", "Rs.1,200.00", "Rs.1.00"];

function fakeDms({ warning = false, pages = {}, family = "Tiago EV", colour = "PREWT_CRNBKH" } = {}) {
  const log = [];
  let view = "login", query = null, page = 0;
  const lines = () => {
    if (view === "login") return ['text "User ID" (focused)', 'password "Password"', 'link "Login"'];
    const bar = ['menuitem "Site Map"', 'tab "Service Request"', 'tab "Vehicles"'];
    if (view === "vehicles" && query) return [...bar, 'button "Vehicles:Go"', 'text "Chassis No"'];
    if (view === "vehicles") return [...bar, 'button "Vehicles:Query"', `text "Chassis No" value="${last["Chassis No"] || "MAT000000OTHER001"}" (readonly)`, ...(last["Chassis No"] && colour ? [`text "Chassis Color" value="${colour}" (readonly)`, 'textbox "Long Description" value="EV 45 kWh Body Color : Prestine White Dual Tone" (readonly)'] : [])];
    if (view === "map") return [...bar, 'link "Pricing Administration"', 'link "Products"', 'link "Rate List"', 'link "Rate List Line Items"', 'link "Products"'];
    if (view === "rate") return [...bar, 'button "Rate Lists:New"', 'presentation "Rate List Line Items"', 'link "Rate List Line Items"', 'text "Rate List" value="x"'];
    if (view === "lines") return [...bar, ...RATES.map((c) => `gridcell "${c}"`)];
    if (view === "jobs" && query) return [...bar, 'button "Job Codes:Go"', 'button "Job Codes:Cancel"', 'text "Job Code"', 'text "Job Code Desc"', 'text "Parent Product Line"'];
    if (view === "jobs") return [...bar, 'button "Job Codes:Query"', ...(shown()[page] || []).flat().map((c) => `gridcell "${c}"`), 'span "Next record set"', 'text "Job Code" (readonly)', 'text "Job Code Desc" (readonly)', 'text "Parent Product Line" (readonly)'];
    return bar;
  };
  let last = {};
  const shown = () => pages[Object.keys(pages).find((k) => (last["Job Code Desc"] || "").includes(k))] || [];
  const TITLE = { login: "Siebel Workshop", home: "Siebel eDealer Home", map: "Site Map", rate: "Rate List Administration: Jaipur List", lines: "Rate List Line Item Administration: Jaipur List", jobs: "All Job Codes Across Organizations:", vehicles: "Vehicles" };
  const snapshot = async () => ({
    url: view === "login" ? START : `https://${HOST}/siebel/app/workshop/enu?SWECmd=GotoView`, title: TITLE[view], dialogs: warning && view !== "login" ? [{ message: "Session Warning: another session is active" }] : [],
    frames: [{ frame: 0, elements: lines().map((l, i) => `[0-${i + 1}] ${l}`), text: view === "jobs" ? `Job Codes 1 of ${shown().length > page + 1 ? "5+" : "5"}` : "" }],
  });
  const act = async (_id, b) => {
    const el = b.ref ? parseElement((await snapshot()).frames[0].elements[Number(b.ref.split("-")[1]) - 1]) : null;
    log.push({ action: b.action, name: el?.name, text: b.text, url: b.url, q: b.requireQueryMode });
    if (b.action === "goto") view = "login";
    if (b.action === "login") { assert.equal(b.password, "pw"); view = "home"; }
    if (b.action === "click") {
      if (el.name === "Site Map") view = "map";
      else if (el.name === "Rate List") view = "rate";
      else if (el.name === "Rate List Line Items" && el.role === "link") view = "lines";
      else if (el.name === "Products") { view = "jobs"; query = null; }
      else if (el.name === "Vehicles") { view = "vehicles"; query = null; last = {}; }
      else if (el.name === "Vehicles:Query") query = {};
      else if (el.name === "Vehicles:Go") { last = query; query = null; }
      else if (el.name === "Job Codes:Query") query = {};
      else if (el.name === "Job Codes:Go") { assert.equal(query["Parent Product Line"], family); last = query; query = null; page = 0; }
      else if (el.name === "Next record set") page = Math.min(page + 1, shown().length - 1);
      else assert.fail(`clicked ${el.name}`);
    }
    if (b.action === "fill") { assert.ok(query, "typed outside search mode"); if (b.requireQueryMode) assert.deepEqual(query, {}); query[el.name] = b.text; }
    return {};
  };
  const status = async () => ({ open: log.length > 0, url: (await snapshot()).url });
  return { log, act, snapshot, status, view: () => view };
}
function setup(dms, { clock, granted = true, car = { ok: true, family: "Tiago EV", parts: [] }, paint = { ok: true, colour: "PREWT_CRNBKH", colour_from: "Tata DMS, this chassis", paint_type: "metallic", sure: false, why: "From our colour list." } } = {}) {
  const leases = [], asked = [];
  const store = {
    client: { rpc: async (fn, args) => { asked.push([fn, args]); return { data: fn === "bodyshop_ai_ev_paint" ? paint : car, error: null }; } },
    leaseCredential: async (...a) => { leases.push(a); return { granted }; },
    credentialForAgent: async () => ({ username: "u", secret: "pw", allowed_hosts: [HOST] }),
  };
  const tools = Object.fromEntries(evEstimateTools({ agent, cfg, store, task, clientFactory: () => dms, wait: async () => {}, ...(clock ? { clock } : {}), today: () => new Date("2026-12-28T06:00:00Z") }).map((t) => [t.name, t]));
  return { tools, leases, asked };
}
const ask = (o) => ({ jobs: [], paint_panels: [], ...o });

test("only an estimate task of this employee gets the look-ups, and never a browser", async () => {
  const base = { cfg, store: { client: {} }, clientFactory: () => ({}) };
  assert.deepEqual(evEstimateTools({ ...base, agent, task: { id: "x", input: {} } }), []);
  assert.deepEqual(evEstimateTools({ ...base, agent: { ...agent, access: {} }, task }), []);
  const all = await buildToolset({ agent: { ...agent, tools: ["browser"] }, task, store: { client: {} }, cfg, settings: {}, connectors: [{ id: "b", key: "browser", kind: "browser", enabled: true }], agents: [] });
  assert.deepEqual(all.map((t) => t.name), ["read_estimate_car", "see_estimate_pictures", "save_estimate_draft", "estimate_needs_staff", "find_ev_parts", "read_ev_labour"]);
});

test("labour, paint and rate are read, only search fields are typed, and the session stays for the next question", async () => {
  const dms = fakeDms({ pages: {
    'LIKE "*REAR*" AND LIKE "*BUM*ER*" AND LIKE "*CITY A"': [[row(1, "PM0345A", "METALLIC COLOUR PAINTING: REAR BUMPER -CITY A", "4,700"), row(2, "PM0345C", "METALLIC COLOUR PAINTING: REAR BUMPER -CITY C", "4,559")]],
    'LIKE "*REAR*" AND LIKE "*BUM*ER*"': [[row(1, "547027", "R/R OF ONE TAIL LAMP (INCLUDING REAR BUMPER)", "0.5")], [row(1, "882010", "REPLACE REAR BUMBER", "0.32"), row(2, "882011", "OLD CODE", "9", "Tiago EV", "Inactive")]],
    "LAMP": [[row(1, "3MHLRESTORE", "HEADLIGHT LAMP RESTORATION - 3M", "800"), row(2, "601000", "R/R BODY SHELL WITH HEAD LAMP", "58")]],
  } });
  const { tools, leases, asked } = setup(dms);
  const r = await tools.read_ev_labour.execute(ask({ jobs: ["rear bumper", "head lamp"], paint_panels: ["REAR BUMPER"] }));
  assert.ok(!r.is_error, r.content);
  assert.match(r.content, /Insurance Rs\. 750, Paid Rs\. 1200/);
  assert.match(r.content, /"job_code":"882010","name":"REPLACE REAR BUMBER","hours":0.32,"sac":"998714"/);
  assert.match(r.content, /"job_code":"PM0345A".*"amount":4700/);
  assert.match(r.content, /3MHLRESTORE.*"amount":800/); // rupees, not 800 hours
  assert.match(r.content, /"601000".*"hours":58/); // hours, not Rs. 58
  assert.doesNotMatch(r.content, /882011|PM0345C|NOT FINISHED/);
  assert.match(r.content, /28 Dec 2026/);
  assert.deepEqual(asked, [["bodyshop_ai_ev_parts", { p_task_id: "t-1" }], ["bodyshop_ai_ev_paint", { p_task_id: "t-1", p_code: "PREWT_CRNBKH", p_name: "Prestine White Dual Tone" }]]);
  assert.match(r.content, /PAINT TYPE: metallic.*not confirmed, please check/);
  const typed = dms.log.filter((x) => x.action === "fill");
  assert.ok(typed.every((x) => ["Job Code", "Job Code Desc", "Parent Product Line", "Chassis No"].includes(x.name)));
  assert.ok(typed.filter((x) => ["Job Code Desc", "Chassis No"].includes(x.name)).every((x) => x.q === true));
  assert.ok(dms.log.every((x) => ["goto", "login", "click", "fill"].includes(x.action)));
  assert.equal(dms.log.filter((x) => x.action === "login").length, 1);
  const before = dms.log.length;
  assert.match((await tools.read_ev_labour.execute(ask({ jobs: ["REAR BUMPER"] }))).content, /882010/);
  assert.equal(dms.log.length, before, "what was read is not read again");
  await tools.read_ev_labour.execute(ask({ jobs: ["door"] }));
  assert.equal(dms.log.filter((x) => x.action === "login").length, 1, "a new question goes on in the same session");
  assert.ok(leases.some((l) => l[0] === "c" && l[1] === "ev"));
});

test("login in use: nothing is opened; Session Warning: it stops and signs out", async () => {
  const busy = fakeDms();
  const a = await setup(busy, { granted: false }).tools.read_ev_labour.execute(ask({ jobs: ["rear bumper"] }));
  assert.equal(a.is_error, true);
  assert.match(a.content, /Another AI employee/);
  assert.deepEqual(busy.log, []);
  const warned = fakeDms({ warning: true });
  const b = await setup(warned).tools.read_ev_labour.execute(ask({ jobs: ["rear bumper"] }));
  assert.match(b.content, /Session Warning/);
  assert.match(warned.log.at(-1).url, /Logoff/);
  assert.ok(b.later, "the task goes on by itself later");
  assert.ok(!warned.log.some((x) => x.action === "click"));
});

test("a list that looks different gives no numbers", async () => {
  const dms = fakeDms({ pages: { DOOR: [[row(1, "111", "DOOR", "1", "Nexon EV")]] } });
  const r = await setup(dms).tools.read_ev_labour.execute(ask({ jobs: ["door"] }));
  assert.match(r.content, /looks different/);
  assert.doesNotMatch(r.content, /"hours"/);
  const cell = (n) => ({ role: "gridcell", name: n });
  assert.throws(() => jobRows([cell("111")], "Tiago EV"), /looks different/);
  assert.deepEqual(jobRows([], "Tiago EV"), []);
  assert.throws(() => rateRows([cell("INSURANCE-PCBU"), cell("Unchecked")]), /looks different/);
});

test("wrong questions are refused before the DMS is opened", async () => {
  const dms = fakeDms();
  const { tools } = setup(dms);
  assert.equal((await tools.read_ev_labour.execute(ask({}))).is_error, true);
  const jobs = Array.from({ length: 45 }, (_, i) => `panel ${i + 1}`);
  const pages = Object.fromEntries(jobs.map((j) => [`LIKE "*${j.toUpperCase().replace(/ /g, "*")}*"`, [[row(1, `${1000 + j.length}`, j.toUpperCase(), "0.5")]]]));
  const big = fakeDms({ pages });
  const many = await setup(big).tools.read_ev_labour.execute(ask({ jobs }));
  assert.equal(many.is_error, undefined);
  assert.doesNotMatch(many.content, /NOT FINISHED|STILL TO READ/);
  assert.equal(big.log.filter((x) => x.name === "Job Code Desc" && x.action === "fill").length, 45);
  const none = setup(fakeDms(), { car: { ok: false, error: "The exact model of this car is not known." } }).tools;
  assert.equal((await none.read_ev_labour.execute(ask({ jobs: ["door"] }))).is_error, true);
  assert.equal((await none.find_ev_parts.execute({ searches: ["door"] })).is_error, true);
});

test("parts: every question is asked for this task and answered as it is", async () => {
  const part = { part_no: "5424AA01", name: "REAR BUMPER SKIN", rate: null, rate_source: null, jobs_same_type: 0, jobs_same_model: 2 };
  const { tools, asked } = setup(fakeDms(), { car: { ok: true, family: "Tiago EV", product_line: "Tiago EV LR", colour: "Pristin Whte", parts: [part] } });
  const r = await tools.find_ev_parts.execute({ searches: ["rear bumper"], part_nos: ["5424AA01"], billed_with: ["5424AA01"] });
  assert.match(r.content, /MODEL: Tiago EV \/ Tiago EV LR; COLOUR: Pristin Whte/);
  assert.match(r.content, /"rate":null/);
  assert.deepEqual(asked.map(([, a]) => a), [{ p_task_id: "t-1", p_find: "rear bumper" }, { p_task_id: "t-1", p_part_nos: ["5424AA01"] }, { p_task_id: "t-1", p_billed_with: "5424AA01" }]);
  assert.equal((await tools.find_ev_parts.execute({})).is_error, true);
});

test("the search is by Tata's words: no side, no \"replace\", HEADLAMP is HEAD LAMP", async () => {
  const dms = fakeDms();
  await setup(dms).tools.read_ev_labour.execute(ask({ jobs: ["headlamp left", "replace LH front fender", "left"] }));
  assert.deepEqual(dms.log.filter((x) => x.name === "Job Code Desc" && x.action === "fill").map((x) => x.text), ['LIKE "*HEAD*LAMP*"', 'LIKE "*FRONT*" AND LIKE "*FENDER*"', 'LIKE "*LEFT*"']);
});

test("the paint type is never asked: the tool finds the colour, or goes on without it", async () => {
  const schema = setup(fakeDms()).tools.read_ev_labour.input_schema;
  assert.deepEqual(Object.keys(schema.properties), ["jobs", "paint_panels"]);
  const pages = { BONNET: [[row(1, "PP0310A", "PEARL COLOUR PAINTING: BONNET -CITY A", "8,489")]] };
  const none = fakeDms({ colour: "", pages });
  const a = setup(none, { paint: { ok: true, colour: "Pearlsent_Wh", colour_from: "registration data", paint_type: "pearl", sure: true, why: "x" } });
  const r = await a.tools.read_ev_labour.execute(ask({ paint_panels: ["BONNET"] }));
  assert.deepEqual(a.asked[1][1], { p_task_id: "t-1", p_code: null, p_name: null });
  assert.ok(none.log.some((x) => x.name === "Job Code" && x.text === "PP*"));
  assert.match(r.content, /PP0310A/);
  assert.doesNotMatch(r.content, /not confirmed/);
  // only labour: the vehicle page is not opened
  const lab = fakeDms();
  await setup(lab).tools.read_ev_labour.execute(ask({ jobs: ["door"] }));
  assert.ok(!lab.log.some((x) => x.name === "Vehicles"));
});

test("a list too long for one call is read in parts, and the parts are kept", async () => {
  let t = 0;
  const dms = fakeDms();
  const { tools } = setup(dms, { clock: () => (t += 200_000) });
  const jobs = ["bonnet", "fender", "door", "grill", "mirror"];
  const first = (await tools.read_ev_labour.execute(ask({ jobs }))).content;
  assert.match(first, /STILL TO READ: /);
  for (let i = 0; i < 4; i++) await tools.read_ev_labour.execute(ask({ jobs }));
  assert.doesNotMatch((await tools.read_ev_labour.execute(ask({ jobs }))).content, /STILL TO READ/);
  assert.equal(dms.log.filter((x) => x.name === "Job Code Desc" && x.action === "fill").length, 5);
  assert.equal(dms.log.filter((x) => x.action === "login").length, 1);
});
