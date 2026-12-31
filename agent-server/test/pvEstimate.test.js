// Look-ups of the PV estimate employee (DBL-0330): prices, labour, part numbers, and the shared DMS login.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hourlyRate, labourLines, paintLevel, priceLine, pvEstimateTools, tataLines } from "../src/tools/pvEstimate.js";
import { buildToolset } from "../src/tools/index.js";

const HOST = "dms.example.com";
const access = { pv_estimate: true, browser: { allowed_hosts: [HOST], start_url: `https://${HOST}/app?SWECmd=Start`, credentials: ["dms"], login: { credential: "dms" } } };
const agent = { id: "a1", name: "PV", department: "Service", tools: ["browser"], access };
const cfg = { env: { AI_OS_BROWSER_URL: "http://browser", BROWSER_HOST_TOKEN: "x" } };
const task = { id: "t1", input: { reg: "RJ00XX0001", chassis: "MAT878024XXX00001" } };
const price = (p, mrp, before, slab = "SLAB 18%") => ({ Part__: p, Part_Description: `NAME ${p}`, Unit_of_Measure: "Each", Promotional_Price: mrp, Purchase_Price: before, TM_HSN_Code: "8708.10.90", TM_Tax_Slab: slab });
const job = (code, hours, value, o = {}) => ({ TM_Job_Code_Picked: code, TM_Job_Code_Desc: `JOB ${code}`, TM_Remarks: "", TM_Actual_Duration: String(hours), No_of_jobs: "1", TM_Total_Job_Price: value, TM_SAC_Code: "998714", sr: "SR-1", date: "2026-12-01", near: true, family: true, ...o });

test("a price is the exact one before GST, and none when the two prices do not fit", () => {
  const p = priceLine(price("P1", "Rs.13,637.00", "Rs.11,557.00"), "28 Dec 2026");
  assert.deepEqual([p.rate, p.gst_pct, p.hsn, p.rate_source], [11556.78, 18, "8708.10.90", "PCBU price list 28 Dec 2026"]);
  for (const bad of [price("P1", "13637", "9000"), price("P1", "0", "0"), price("P1", "13637", "11557", ""), price("P1", "", "")]) {
    const r = priceLine(bad, "x");
    assert.equal(r.rate, null); assert.equal(r.rate_source, undefined);
  }
});

test("labour: hours of the past job at today's hourly rate; paint keeps its amount; Rs. 0 is no rate", () => {
  const jobs = [job("882010", 1, "Rs.750.00", { sr: "SR-1", date: "2026-09-01", TM_Remarks: "Replace Rear bumper" }), job("882010", 1, "Rs.800.00", { sr: "SR-2", date: "2026-12-21" }), job("671010", 2.2, "1,650.00", { date: "2026-09-01" }),
    job("PP0345A", 9643.88, "9,643.88"), job("OTFIT", 1, "0"), job("999999", 1, "900", { family: false, near: false, date: "2026-12-27" }), job("401010", 0.5, "1,500.00", { No_of_jobs: "4", date: "2026-12-26" })];
  const hourly = hourlyRate(jobs);
  assert.deepEqual(hourly, { rate: 800, sr: "SR-2", date: "2026-12-21" }); // not the other family, not the 4-job line
  const by = Object.fromEntries(labourLines(jobs, null, hourly).map((l) => [l.code, l]));
  assert.deepEqual([by["882010"].rate, by["882010"].cars, by["882010"].rate_source], [800, 2, "DMS job on SR-2, 21/12/2026"]);
  assert.equal(by["671010"].rate, 1760);
  assert.match(by["671010"].rate_source, /SR-1, 01\/09\/2026; Rs\. 800\/hour from SR-2, 21\/12\/2026/);
  assert.deepEqual([by.PP0345A.rate, by.PP0345A.hours], [9643.88, null]);
  assert.equal(by["401010"].rate, 375);
  assert.equal(by.OTFIT, undefined);
  assert.deepEqual(labourLines(jobs, ["bumper"], hourly).map((l) => l.code), ["882010"]);
});

// A stand-in of the browser host and of the database.
function world({ lists = () => ({ rows: [] }), url = `https://${HOST}/siebel/app/workshop/enu?SWECmd=GotoView`, dialogs = [], granted = [true], tables = {}, credential = true } = {}) {
  const log = [], leases = [];
  let inside = false;
  const at = () => (inside ? url : `https://${HOST}/app?SWECmd=Start`);
  const client = {
    open: async (id, b) => { log.push(["open", b.url]); inside = false; },
    status: async () => ({ open: inside, url: at() }),
    snapshot: async () => ({ url: at(), title: "Siebel", dialogs: [], frames: [{ frame: 0, text: "", elements: inside && /GotoView/.test(url) ? [] : ['[0-1] text "User ID"', '[0-2] password "Password"'] }] }),
    act: async (id, b) => {
      log.push([b.action === "siebel" ? b.step : b.action, b]);
      assert.deepEqual(b.allowedHosts, [HOST]);
      if (b.action === "goto") inside = false;
      if (b.action === "login") inside = true;
      if (b.action === "login") return { dialogs: dialogs.map((message) => ({ message })) };
      if (b.action !== "siebel") return {};
      const r = lists(b, log);
      return { data: { lists: (b.read || []).map((q) => ({ list: q.list, found: true, missing: [], more: false, ...r })) } };
    },
  };
  const from = (t) => {
    let rows = tables[t] || [];
    const b = { select: () => b, order: () => b, gte: () => b, eq: (c, v) => (rows = rows.filter((r) => r[c] === v), b), like: (c, v) => (rows = rows.filter((r) => r[c].startsWith(v.replace("%", ""))), b), in: (c, v) => (rows = rows.filter((r) => v.includes(r[c])), b), range: (a, z) => (rows = rows.slice(a, z + 1), b), then: (ok) => ok({ data: rows, error: null }) };
    return b;
  };
  const store = {
    client: { from },
    leaseCredential: async (n, a, t, s) => { leases.push(s ?? 900); return { granted: granted.length > 1 ? granted.shift() : granted[0] }; },
    credentialForAgent: async () => { if (!credential) throw new Error("no"); return { username: "u", secret: "s", allowed_hosts: [HOST] }; },
  };
  const make = (o = {}) => Object.fromEntries(pvEstimateTools({ agent, cfg, store, task, clientFactory: () => client, wait: async () => {}, now: () => new Date("2026-12-28T06:00:00Z"), ...o }).map((t) => [t.name, t]));
  return { log, leases, store, make, steps: () => log.map((l) => l[0]) };
}
const signedOut = (w) => { const last = w.log.at(-1); return last[0] === "goto" && /SWECmd=Logoff/.test(last[1].url); };
const logins = (w) => w.steps().filter((s) => s === "login").length;

test("only this employee gets the look-ups, and it gets no general browser", async () => {
  const w = world();
  assert.deepEqual(w.make({ agent: { ...agent, access: { ...access, pv_estimate: "true" } } }), {});
  assert.deepEqual(Object.keys(w.make()), ["pv_parts_used", "pv_part_prices", "pv_tata_labour", "pv_past_labour"]);
  const names = async (a) => {
    const r = await buildToolset({ agent: a, task, store: w.store, cfg, settings: {}, agents: [a], connectors: [{ id: "browser", key: "browser", kind: "browser", name: "Browser", enabled: true, config: {} }] });
    return (r.tools || r).map((t) => t.name);
  };
  const mine = await names(agent);
  assert.ok(mine.includes("pv_part_prices"));
  assert.ok(!mine.some((n) => /^browser_|fetch_url/.test(n)), mine.join());
  assert.ok((await names({ ...agent, access: { ...access, pv_estimate: undefined } })).some((n) => n.startsWith("browser_")));
});

test("prices: one sign-in for all parts, exact numbers only, and the session stays for the next question", async () => {
  const w = world({ lists: (b) => ({ rows: b.fields?.Part__ === "P100" ? [price("P100", "118", "100"), price("P1000", "236", "200")] : [] }) });
  const r = await w.make().pv_part_prices.execute({ items: [{ part_no: "p100" }, { part_no: "P999" }] });
  assert.ok(!r.is_error, r.content);
  assert.match(r.content, /"rate":100,/); assert.doesNotMatch(r.content, /P1000/); assert.match(r.content, /P999: not in the price list/);
  assert.equal(logins(w), 1);
});

test("a look-up that breaks off gives what it has and goes on from there", async () => {
  let n = 0;
  const w = world({ lists: (b) => { if (b.step === "query" && ++n === 2) throw new Error("page is busy"); return { rows: b.step === "query" ? [price("P100", "118", "100")] : [] }; } });
  const t = w.make().pv_part_prices, items = [{ part_no: "P100" }, { part_no: "P200" }];
  const r = await t.execute({ items });
  assert.match(r.content, /"rate":100,[\s\S]*Stopped: page is busy[\s\S]*STILL TO READ: P200/);
  assert.doesNotMatch((await t.execute({ items })).content, /STILL TO READ/);
  assert.equal(w.log.filter((l) => l[0] === "query" && l[1].fields.Part__ === "P100").length, 1, "P100 is not read twice");
  assert.equal(logins(w), 1);
});

test("the login in use: waits, never fights, never signs in", async () => {
  const w = world({ granted: [false] });
  const r = await w.make().pv_part_prices.execute({ items: [{ part_no: "P100" }] });
  assert.equal(r.is_error, true); assert.match(r.content, /Another AI employee/); assert.deepEqual(w.log, []);
  const late = world({ granted: [false, false, true] });
  assert.ok(!(await late.make().pv_part_prices.execute({ items: [{ part_no: "P100" }] })).is_error);
  const person = world({ dialogs: ["You Exceed Max Concurrent Sessions"], url: `https://${HOST}/app?SWECmd=Start` });
  const p = await person.make().pv_part_prices.execute({ items: [{ part_no: "P100" }] });
  assert.match(p.content, /already in use/); assert.ok(p.later);
  assert.equal(logins(person), 3); assert.ok(signedOut(person));
  const none = world({ credential: false });
  assert.match((await none.make().pv_part_prices.execute({ items: [{ part_no: "P100" }] })).content, /not given to this employee/);
  assert.ok(!none.steps().includes("login"));
});

test("past labour: skips the car itself, no customer columns, kept for the run", async () => {
  const srs = [{ SR_Number: "SR-A", Serial_Number: "MAT878024XXX00001", Created: "20/12/2026" }, { SR_Number: "SR-B", Serial_Number: "MAT878024XXX00002", Created: "19/12/2026" }];
  const w = world({ tables: { job_card_closed_data: [{ id: 1, chassis_number: "MAT878024XXX00002", sr_type: "Accident" }] }, lists: (b) => ({ rows: b.step === "row" ? [{ TM_Job_Code_Picked: "882010", TM_Job_Code_Desc: "REAR BUMPER", TM_Remarks: "", TM_Actual_Duration: "1", No_of_jobs: "1", TM_Total_Job_Price: "800", TM_SAC_Code: "998714" }] : b.step === "search" ? srs : [] }) });
  const t = w.make();
  const r = await t.pv_past_labour.execute({ scope: "family", cars: 5 });
  assert.match(r.content, /1 past accident cars read[\s\S]*Rs\. 800 today[\s\S]*882010[\s\S]*same variant/);
  const fields = w.log.find((l) => l[0] === "search")[1].fields;
  assert.deepEqual(fields, { "Service Type": "Accident", Status: "Closed", "SR Date": ">= 01/06/2026", "Chassis No": "MAT878024XXX00002" });
  const columns = w.log.flatMap((l) => (l[1].read || []).flatMap((q) => q.columns)).join();
  assert.doesNotMatch(columns, /Name|Phone|Mobile|Contact|Account/i);
  const before = w.log.length;
  assert.match((await t.pv_past_labour.execute({ scope: "family", cars: 5, words: ["bumper"] })).content, /882010/);
  assert.equal(w.log.length, before);
});

test("parts used: this family only, same variant first, no DMS when the chassis is known", async () => {
  const card = (n, ch) => ({ id: n, job_card_number: `JC-MBTPLT-JP1-${n}`, chassis_number: ch, product_line: "Model" });
  const bill = (n, part) => ({ id: `${n}${part}`, job_card_no: `JC-MbtPlt-JP1-${n}`, invoice_date: "2026-12-01", source_row_key: `PV|JC|INV|d|18|1|${part}|1` });
  const w = world({ tables: {
    job_card_closed_data: [card(1, "MAT878024XXX00002"), card(2, "MAT878030XXX00003"), card(3, "MAT878030XXX00004"), card(4, "MAT999001XXX00005")],
    busy_parts: [bill(1, "GATE1"), bill(1, "CLIP"), bill(2, "GATE2"), bill(3, "GATE2"), bill(4, "GATE9")],
    part_master: [["GATE1", "TAILGATE A"], ["GATE2", "TAILGATE B"], ["GATE9", "TAILGATE C"], ["CLIP", "TRIM CLIP"]].map(([part_number, part_description]) => ({ part_number, part_description })),
  } });
  const t = w.make().pv_parts_used;
  const r = (await t.execute({ words: ["tailgate"] })).content;
  assert.ok(r.indexOf("GATE1") < r.indexOf("GATE2") && !r.includes("GATE9") && !r.includes("CLIP"), r);
  assert.match((await t.execute({ together_with: "gate1" })).content, /1 of them have gate1[\s\S]*CLIP/);
  assert.equal((await t.execute({})).is_error, true);
  assert.deepEqual(w.log, []);
});

test("chassis not known: read by car number; two chassis = ask staff", async () => {
  const noChassis = { id: "t1", input: { reg: "RJ00XX0001", chassis: null } };
  const rows = (...c) => ({ lists: (b) => ({ rows: b.step === "search" && b.fields["Registration No."] ? c.map((x) => ({ SR_Number: "S", Serial_Number: x, Created: "" })) : [] }) });
  const one = world(rows("MAT878024XXX00001", "MAT878024XXX00001"));
  assert.match((await one.make({ task: noChassis }).pv_parts_used.execute({ words: ["lamp"] })).content, /^Chassis MAT878024XXX00001/);
  const two = world(rows("MAT878024XXX00001", "MAT878024XXX00002"));
  assert.match((await two.make({ task: noChassis }).pv_parts_used.execute({ words: ["lamp"] })).content, /2 chassis numbers/);
});

test("labour by part: cars of any model that got it, own family and others in turn, marked as other model", async () => {
  const card = (n, ch) => ({ id: n, job_card_number: `JC-MBTPLT-JP1-${n}`, chassis_number: ch, sr_type: "Accident", closed_date_time: `2026-12-0${n}` });
  const w = world({
    tables: {
      job_card_closed_data: [card(1, "MAT999001XXX00005"), card(2, "MAT999001XXX00006"), card(3, "MAT878030XXX00004"), { ...card(4, "MAT999001XXX00007"), sr_type: "Paid Service" }, card(5, "MAT878024XXX00001")],
      busy_parts: [1, 2, 3, 4, 5].map((n) => ({ id: n, job_card_no: `JC-MbtPlt-JP1-${n}`, invoice_date: "2026-12-01", source_row_key: "PV|JC|INV|d|18|1|GATE1|1" })),
      part_master: [{ part_number: "GATE1", part_description: "TAILGATE ASSY" }],
    },
    lists: (b, log) => {
      if (b.step === "search") return { rows: [{ SR_Number: `SR-${b.fields["Chassis No"].slice(-1)}`, Serial_Number: b.fields["Chassis No"], Created: "05/12/2026" }] };
      if (b.step !== "row") return {};
      const own = log.filter((l) => l[0] === "search").at(-1)[1].fields["Chassis No"].startsWith("MAT878");
      return { rows: [{ TM_Job_Code_Picked: own ? "882010" : "882040", TM_Job_Code_Desc: "X", TM_Remarks: "", TM_Actual_Duration: own ? "1" : "3.2", No_of_jobs: "1", TM_Total_Job_Price: own ? "800" : "2640" }] };
    },
  });
  const t = w.make().pv_past_labour;
  const ask = { with_parts: ["tailgate assy"], cars: 5 };
  const [r] = await Promise.all([t.execute(ask), t.execute(ask)]); // asked twice at once: one session, one after the other
  assert.deepEqual(w.log.filter((l) => l[0] === "search").map((l) => l[1].fields["Chassis No"]), ["MAT878030XXX00004", "MAT999001XXX00006", "MAT999001XXX00005"]);
  assert.match(r.content, /"code":"882040".*"from":"other model".*"rate":2560,"rate_source":"DMS job on SR-[56], 05\/12\/2026 \(other model\); Rs\. 800\/hour from SR-4/);
  assert.equal((await t.execute({})).is_error, true);
  assert.equal((await t.execute({ scope: "family", with_parts: ["x"] })).is_error, true);
});

const tataRow = (code, hours, o = {}) => ({ TM_Job_Code: code, TM_Job_Code_Desc: `JOB ${code}`, TM_Labour_Billing_Hrs: String(hours), TM_Product_Line_Level_1_1: "Nexon", TM_Status: "Active", TM_SAC_Code: "998714", ...o });
test("Tata's list: billing hours x today's hour; paint and fixed prices are rupees; other models and closed codes are left out", () => {
  const hourly = { rate: 800, sr: "SR-2", date: "2026-12-21" };
  const rows = [tataRow("882040", 2), tataRow("882040", 2), tataRow("PP0330A", 9921.6), tataRow("3MIAR", 3600), tataRow("1", 1, { TM_Product_Line_Level_1_1: "Nexon EV" }), tataRow("2", 1, { TM_Status: "Inactive" }), tataRow("3", 0)];
  const lines = tataLines(rows, "Nexon", hourly, "28 Dec 2026");
  assert.deepEqual(lines.map((l) => [l.code, l.hours, l.rate]), [["882040", 2, 1600], ["PP0330A", null, 9921.6], ["3MIAR", null, 3600]]);
  assert.equal(lines[0].rate_source, "Tata job list 28 Dec 2026; Rs. 800/hour from SR-2, 21/12/2026");
  const level = paintLevel([job("PP0330A", 9921.6, "10,517.00", { sr: "SR-3", date: "2026-12-20" }), job("PP0330A", 1, "99,999", { date: "2026-12-27" }), job("PP0330A", 1, "9,922", { family: false, date: "2026-12-28" })], rows);
  assert.deepEqual(level, { factor: 1.06, sr: "SR-3", date: "2026-12-20" }); // not the odd price, not another family
  const paint = tataLines(rows, "Nexon", hourly, "x", level);
  assert.deepEqual(paint.map((l) => l.rate), [1600, 10516.9, 3600]); assert.match(paint[1].rate_source, /paint price level of SR-3/);
  const none = tataLines(rows, "Nexon", null, "x")[0];
  assert.deepEqual([none.hours, none.rate, none.rate_source], [2, null, undefined]);
});

const nexon = { tables: { job_card_closed_data: [{ id: 1, chassis_number: "MAT878024XXX00009", sr_type: "Accident", parent_product_line: "Nexon" }] } };
const tataWorld = (o = {}) => world({ ...nexon, ...o, lists: (b) => {
  if (b.step === "search") return { rows: [{ SR_Number: "SR-B", Serial_Number: "MAT878024XXX00002", Created: "19/12/2026" }] };
  if (b.step === "row") return { rows: [{ TM_Job_Code_Picked: "882010", TM_Job_Code_Desc: "X", TM_Remarks: "", TM_Actual_Duration: "1", No_of_jobs: "1", TM_Total_Job_Price: "800" }] };
  return b.step === "query" ? (o.answer?.(b) ?? { rows: [tataRow("882040", 2), tataRow("PP0330A", 9921.6, { TM_Job_Code_Desc: "PAINT TAILGATE CITY A" }), tataRow("PP0330B", 9000, { TM_Job_Code_Desc: "PAINT TAILGATE CITY B" })] }) : {};
} });

test("Tata's list: this model only, one sign-in, kept for the run", async () => {
  const w = tataWorld(), t = w.make().pv_tata_labour;
  const r = await t.execute({ jobs: ["tailgate"], paint_panels: ["TAILGATE"], paint_type: "pearl" });
  assert.ok(!r.is_error, r.content);
  assert.match(r.content, /for Nexon\. One hour costs Rs\. 800[\s\S]*tailgate:\n[^\n]*"code":"882040"[^\n]*"rate":1600[^\n]*\npaint TAILGATE \(pearl\):\n[^\n]*PP0330A/);
  assert.doesNotMatch(r.content, /PP0330B/);
  const asked = w.log.filter((l) => l[0] === "query").map((l) => l[1].fields);
  assert.deepEqual(asked, [{ TM_Job_Code: 'NOT LIKE "P*"', TM_Job_Code_Desc: 'LIKE "*TAIL*GATE*"', TM_Product_Line_Level_1_1: "Nexon" }, { TM_Job_Code: "PP*", TM_Job_Code_Desc: 'LIKE "*TAIL*GATE*" AND LIKE "*CITY A"', TM_Product_Line_Level_1_1: "Nexon" }]);
  assert.equal(logins(w), 1);
  const before = w.log.length;
  await t.execute({ jobs: ["tailgate"] });
  assert.equal(w.log.length, before);
});

test("Tata's list: nothing is taken from a changed list or for an unknown model, and bad questions stop early", async () => {
  const changed = tataWorld({ answer: () => ({ rows: [tataRow("1", 1)], missing: ["TM_Labour_Billing_Hrs"] }) });
  const r = await changed.make().pv_tata_labour.execute({ jobs: ["bumper"] });
  assert.equal(r.is_error, true); assert.match(r.content, /looks different/);
  const unknown = tataWorld({ tables: {} });
  assert.match((await unknown.make().pv_tata_labour.execute({ jobs: ["bumper"] })).content, /model name[\s\S]*pv_past_labour/);
  const w = tataWorld(), t = w.make().pv_tata_labour;
  for (const bad of [{}, { paint_panels: ["DOOR"] }]) assert.equal((await t.execute(bad)).is_error, true);
  assert.deepEqual(w.log, []);
  let n = 0;
  const half = tataWorld({ answer: () => { if (++n === 2) throw new Error("page is busy"); return { rows: [tataRow("882010", 1)] }; } });
  assert.match((await half.make().pv_tata_labour.execute({ jobs: ["bumper", "lamp"] })).content, /"code":"882010"[\s\S]*Stopped: page is busy/);
});

test("Tata's list: paint at the price level of the newest billed paint job, also of another panel", async () => {
  const paint = tataRow("PP0350A", 5000, { TM_Job_Code_Desc: "PAINT QUARTER CITY A" });
  const w = world({ ...nexon, lists: (b) => {
    if (b.step === "search") return { rows: [{ SR_Number: "SR-B", Serial_Number: "MAT878024XXX00002", Created: "19/12/2026" }] };
    if (b.step === "row") return { rows: [["882010", "800"], ["PP0350A", "5,300.00"]].map(([c, v]) => ({ TM_Job_Code_Picked: c, TM_Job_Code_Desc: "X", TM_Remarks: "", TM_Actual_Duration: "1", No_of_jobs: "1", TM_Total_Job_Price: v })) };
    return b.step === "query" ? { rows: b.fields.TM_Job_Code === "PP0350A" ? [paint] : [tataRow("PP0330A", 1000, { TM_Job_Code_Desc: "PAINT TAILGATE CITY A" })] } : {};
  } });
  const r = await w.make().pv_tata_labour.execute({ paint_panels: ["TAILGATE"], paint_type: "pearl" });
  assert.match(r.content, /"code":"PP0330A"[^\n]*"rate":1060,"rate_source":"Tata job list 28 Dec 2026; paint price level of SR-B, 19\/12\/2026"/);
  assert.doesNotMatch(r.content, /PP0350A/);
});

// 31 Dec 2026: "MAT627*" kept the DMS busy for more than a minute, so no labour could be read.
test("past cars come from our own data and are asked in the DMS by exact chassis, never this car itself", async () => {
  const card = (id, chassis_number, sr_type = "Accident") => ({ id, chassis_number, sr_type, closed_date_time: "2026-12-20T00:00:00Z", parent_product_line: "Nexon" });
  const w = world({
    tables: { job_card_closed_data: [card(1, "MAT878024XXX00001"), card(2, "MAT878024XXX00002"), card(3, "MAT878030XXX00003"), card(4, "MAT878024XXX00004", "Paid Service"), card(5, "MAT999001XXX00005")] },
    lists: (b) => (b.step === "search" ? { rows: [{ SR_Number: `SR ${b.fields["Chassis No"]}`, Serial_Number: b.fields["Chassis No"], Created: "20/12/2026" }] } : b.step === "row" ? { rows: [job("882010", 1, "750.00")] } : { rows: [] }),
  });
  const asked = () => w.log.filter((l) => l[0] === "search").map((l) => l[1].fields["Chassis No"]);
  const r = await w.make().pv_past_labour.execute({ scope: "family" });
  assert.match(r.content, /^2 past accident cars read/);
  assert.deepEqual(asked(), ["MAT878024XXX00002", "MAT878030XXX00003"]);
  w.log.length = 0;
  await w.make().pv_past_labour.execute({ scope: "variant" });
  assert.deepEqual(asked(), ["MAT878024XXX00002"]);
  w.log.length = 0;
  await w.make().pv_tata_labour.execute({ jobs: ["FRONT BUMPER"] });
  assert.ok(asked().length && asked().every((c) => !c.includes("*")));
});
