// Look-ups of the PV estimate employee (DBL-0330): part numbers, part prices and labour for ONE petrol, diesel or CNG car.
// Contract: docs/ai-os-platform/BODYSHOP_AI_ESTIMATE.md
//
// The steps are fixed code, not the model's choice: an employee with access.pv_estimate gets these tools and no general
// browser tool, and the browser host only searches and reads (browser-host/src/siebel.js). So nothing can be changed in
// the DMS. All look-ups of a task go on in one DMS session (dmsSession.js), because the login allows one session and the
// PV job card employee uses it too. Customer names and phone numbers are never read.
import { createBrowserClient, browserConfig } from "../browser/client.js";
import { browserSessionId } from "../dmsBrowser.js";
import { browserPolicy } from "./browser.js";
import { createDmsSession } from "../dmsSession.js";
import { like } from "./evEstimate.js";

const SR = { list: "Service Requests List Applet", columns: ["SR_Number", "Serial_Number", "Created"] };
const JOBS = { list: "Performed Jobs List Applet", columns: ["TM_Job_Code_Picked", "TM_Job_Code_Desc", "TM_Remarks", "TM_Actual_Duration", "No_of_jobs", "TM_Total_Job_Price", "TM_SAC_Code"] };
const PRICES = { list: "List Applet", columns: ["Part__", "Part_Description", "Unit_of_Measure", "Promotional_Price", "Purchase_Price", "TM_HSN_Code", "TM_Tax_Slab"] };
const TATA = { list: "Job Codes List Applet", columns: ["TM_Job_Code", "TM_Job_Code_Desc", "TM_Labour_Billing_Hrs", "TM_Product_Line_Level_1_1", "TM_Status", "TM_SAC_Code"] };
const LEVEL = "paint price level"; // one billed paint job, to compare its price with the list
const TATA_LIST = "All Job Codes Across Organization";
const PAINT = { solid: "PS", metallic: "PM", pearl: "PP" };
const PRICE_LIST = "SPARES PRICE LIST FOR PCBU";
const LOOK_MS = 10 * 60_000; // one call reads this long; what is read is kept, and the next call goes on with the rest

const num = (v) => { const n = Number(String(v ?? "").replace(/^Rs\.?/i, "").replace(/,/g, "").trim()); return Number.isFinite(n) ? n : null; };
const middle = (v) => (v.length ? v.sort((a, b) => a - b)[Math.floor((v.length - 1) / 2)] : null);
const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const chassisOf = (v) => { const c = String(v || "").toUpperCase().trim(); return /^[A-Z0-9]{17}$/.test(c) ? c : null; };
const has = (texts, words) => !words?.length || words.some((w) => texts.some((t) => String(t || "").toLowerCase().includes(String(w).toLowerCase())));
const day = (d) => d.toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" });
const inWords = (d) => d.toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const dmsDate = (v) => { const m = String(v || "").match(/^(\d\d)\/(\d\d)\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
const joined = (t) => String(t || "").toUpperCase().replace(/ /g, ""); // Tata writes both BACK LIGHT and BACKLIGHT
class Stop extends Error {}

// The price list shows the price with GST and, rounded to a rupee, before GST. The exact rate comes from the first;
// when the two do not fit together no rate is given.
export function priceLine(r, today) {
  const mrp = num(r.Promotional_Price), shown = num(r.Purchase_Price), gst = Number(String(r.TM_Tax_Slab || "").match(/(\d+(?:\.\d+)?)\s*%/)?.[1] ?? NaN);
  const rate = mrp > 0 && gst >= 0 ? round(mrp / (1 + gst / 100)) : null;
  const ok = rate != null && Math.abs(rate - shown) <= 1.01;
  return { part_no: r.Part__, description: r.Part_Description, unit: r.Unit_of_Measure || null, hsn: r.TM_HSN_Code || null, gst_pct: Number.isFinite(gst) ? gst : null,
    rate: ok ? rate : null, ...(ok ? { rate_source: `PCBU price list ${today}` } : { note: "no usable price in the price list" }) };
}

const isPaint = (code) => /^P[A-Z]\d/.test(String(code)); // paint codes hold an amount, not hours, in the hours column
// What one hour costs today for this model: the newest job of its family that was billed by the hour.
export function hourlyRate(jobs) {
  const byHour = jobs.filter((j) => j.family && !isPaint(j.TM_Job_Code_Picked) && num(j.No_of_jobs) === 1 && num(j.TM_Actual_Duration) > 0 && num(j.TM_Total_Job_Price) > 0);
  const j = byHour.sort((a, b) => b.date.localeCompare(a.date))[0];
  return j ? { rate: round(num(j.TM_Total_Job_Price) / num(j.TM_Actual_Duration)), sr: j.sr, date: j.date } : null;
}
const onCard = (sr, date) => `${sr}, ${date.split("-").reverse().join("/")}`;

// The same job on several cars becomes one line. Hours come from the past job, the price of an hour from today's rate;
// paint keeps the newest amount. Lines of Rs. 0 have no rate to give.
export function labourLines(jobs, words, hourly = null) {
  const found = new Map();
  for (const j of jobs) {
    const value = num(j.TM_Total_Job_Price), qty = num(j.No_of_jobs) || 1, paint = isPaint(j.TM_Job_Code_Picked), hours = paint ? null : num(j.TM_Actual_Duration);
    if (!(value > 0) || !j.TM_Job_Code_Picked || !has([j.TM_Job_Code_Picked, j.TM_Job_Code_Desc, j.TM_Remarks], words)) continue;
    const key = `${j.TM_Job_Code_Picked}|${paint ? "" : hours}|${j.near}|${j.family}`;
    const line = found.get(key) || { code: j.TM_Job_Code_Picked, job: j.TM_Job_Code_Desc, used_for: [], hours, sac: j.TM_SAC_Code || null, cars: new Set(), date: "", from: j.near ? "same variant" : j.family ? "same family" : "other model" };
    line.cars.add(j.sr);
    if (j.date >= line.date) Object.assign(line, { date: j.date, sr: j.sr, billed: round(value / qty), qty });
    if (j.TM_Remarks && !line.used_for.includes(j.TM_Remarks) && line.used_for.length < 4) line.used_for.push(j.TM_Remarks);
    found.set(key, line);
  }
  return [...found.values()].sort((a, b) => a.code.localeCompare(b.code) || b.date.localeCompare(a.date)).map(({ date, sr, billed, qty, cars, ...l }) => {
    const byHour = hourly && l.hours > 0 && qty === 1;
    return { ...l, cars: cars.size, rate: byHour ? round(l.hours * hourly.rate) : billed,
      rate_source: `DMS job on ${onCard(sr, date)}${l.from === "other model" ? " (other model)" : ""}${byHour && round(l.hours * hourly.rate) !== billed ? `; Rs. ${hourly.rate}/hour from ${onCard(hourly.sr, hourly.date)}` : ""}` };
  });
}

// The workshop bills paint a little above Tata's list (6% in Dec 2026): how much, from the newest past job with the same code.
export function paintLevel(jobs, rows) {
  const listed = new Map(rows.filter((r) => isPaint(r.TM_Job_Code)).map((r) => [r.TM_Job_Code, num(r.TM_Labour_Billing_Hrs)]));
  for (const j of jobs.filter((x) => x.family && listed.get(x.TM_Job_Code_Picked) > 0).sort((a, b) => b.date.localeCompare(a.date))) {
    const factor = num(j.TM_Total_Job_Price) / (num(j.No_of_jobs) || 1) / listed.get(j.TM_Job_Code_Picked);
    if (factor >= 1 && factor <= 1.25) return { factor: Math.round(factor * 1e4) / 1e4, sr: j.sr, date: j.date };
  }
  return null;
}

// Tata's own job list for this model. "Billing Hrs" is what a customer is charged for; for paint and fixed-price jobs
// (3M coating "3600") it holds rupees. The longest real job seen is a body shell change of 66 hours.
export function tataLines(rows, model, hourly, today, paint = null) {
  const same = (a, b) => String(a || "").trim().toUpperCase() === String(b || "").trim().toUpperCase();
  const seen = new Map();
  for (const r of rows) if (r.TM_Job_Code && same(r.TM_Product_Line_Level_1_1, model) && same(r.TM_Status, "Active") && num(r.TM_Labour_Billing_Hrs) > 0) seen.set(r.TM_Job_Code, r);
  return [...seen.values()].map((r) => {
    const n = num(r.TM_Labour_Billing_Hrs), up = isPaint(r.TM_Job_Code) ? paint : null, amount = isPaint(r.TM_Job_Code) || n > 100, rate = amount ? round(n * (up?.factor || 1)) : hourly ? round(n * hourly.rate) : null;
    return { code: r.TM_Job_Code, job: r.TM_Job_Code_Desc, hours: amount ? null : n, sac: r.TM_SAC_Code || null, rate,
      ...(rate == null ? {} : { rate_source: `Tata job list ${today}${up ? `; paint price level of ${onCard(up.sr, up.date)}` : amount ? "" : `; Rs. ${hourly.rate}/hour from ${onCard(hourly.sr, hourly.date)}`}` }) };
  });
}

export const pvEstimateAgent = (agent) => agent?.access?.pv_estimate === true;

export function pvEstimateTools({ agent, cfg, store, task, clientFactory = createBrowserClient, wait = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => new Date(), run = {} }) {
  const conf = browserConfig(cfg);
  const policy = browserPolicy(agent);
  if (!pvEstimateAgent(agent) || !task || !store?.client) return [];
  const reg = String(task.input?.reg || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  let chassis = chassisOf(task.input?.chassis);
  const client = conf && clientFactory(conf);
  const sessionId = browserSessionId(agent);
  const act = (body) => client.act(sessionId, { ...body, allowedHosts: policy.allowedHosts });
  const step = async (body) => (await act({ action: "siebel", ...body })).data.lists;

  const session = client && policy.loginCredential && policy.startUrl ? createDmsSession({ client, id: sessionId, policy, store, agent, task, wait }) : null;
  const dms = async (work) => {
    if (!session) throw new Stop("The DMS browser is not set up for this employee.");
    try { const r = await session.run(work); run.lookupProblem = null; return r; } catch (err) { run.lookupProblem = String(err.message).split("\n")[0].slice(0, 200); throw err; }
  };
  const guarded = (fn) => async (input) => {
    try { return await fn(input || {}); } catch (err) {
      return { content: err.status === 409 ? "A person is using this browser. Try this look-up again later." : `${err instanceof Stop ? "" : "Look-up failed: "}${String(err.message).split("\n")[0].slice(0, 300)}`, is_error: true, ...(err.later || err.status === 409 ? { later: String(err.message).split("\n")[0].slice(0, 200) } : {}) };
    }
  };

  const search = async (fields) => { await step({ step: "screen", name: "Service Request" }); return (await step({ step: "search", fields, read: [SR] }))[0]; };
  // Only when our own service data does not know the chassis.
  async function findChassis() {
    if (chassis) return;
    if (!reg) throw new Stop("This task has no chassis and no car number.");
    const all = [...new Set((await search({ "Registration No.": reg })).rows.map((r) => chassisOf(r.Serial_Number)).filter(Boolean))];
    if (all.length !== 1) throw new Stop(`The DMS shows ${all.length} chassis numbers for ${reg}. Ask staff for the chassis number.`);
    chassis = all[0];
  }

  // Labour of past cars, kept for this run: a second question does not open the DMS again.
  const past = {};
  const srFields = (days, chassisNo) => ({ "Service Type": "Accident", Status: "Closed", "SR Date": `>= ${day(new Date(now().getTime() - days * 86400_000))}`, ...(chassisNo ? { "Chassis No": chassisNo } : {}) });
  async function readCars(searches, want) {
    const jobs = [], cars = [], end = Date.now() + LOOK_MS;
    for (const fields of searches) {
      if (cars.length >= want || Date.now() >= end) break;
      let page = await search(fields);
      for (;;) {
        for (let i = 0; i < page.rows.length && cars.length < want && Date.now() < end; i++) {
          const sr = page.rows[i], ch = String(sr.Serial_Number);
          if (cars.includes(sr.SR_Number) || chassisOf(ch) === chassis) continue;
          let r = (await step({ step: "row", list: SR.list, index: i, column: "Service_Type", read: [JOBS] }))[0];
          cars.push(sr.SR_Number);
          for (let p = 0; ; p++) {
            for (const j of r.rows) jobs.push({ ...j, sr: sr.SR_Number, date: dmsDate(sr.Created), family: ch.startsWith(chassis.slice(0, 6)), near: ch.startsWith(chassis.slice(0, 9)) });
            if (!r.more || p >= 3) break;
            r = (await step({ step: "next", list: JOBS.list, read: [JOBS] }))[0];
          }
        }
        if (!page.more || cars.length >= want || Date.now() >= end) break;
        page = (await step({ step: "next", list: SR.list, read: [SR] }))[0];
      }
    }
    return { jobs, cars: cars.length };
  }

  const list = async (q, name) => { const { data, error } = await q; if (error) throw new Error(`${name}: ${error.message}`); return data || []; };
  const inParts = async (values, size, fn) => { const out = []; for (let i = 0; i < values.length; i += size) out.push(...await fn(values.slice(i, i + size))); return out; };
  // Closed job cards and the parts billed on them, from our own invoices.
  async function billedOn(narrow, days) {
    const cards = new Map(), since = new Date(now().getTime() - days * 86400_000).toISOString();
    for (let from = 0; ; from += 1000) {
      const rows = await list(narrow(store.client.from("job_card_closed_data").select("id,job_card_number,chassis_number,product_line,closed_date_time")).gte("closed_date_time", since).order("id").range(from, from + 999), "job cards");
      for (const r of rows) cards.set(String(r.job_card_number).toUpperCase(), r);
      if (rows.length < 1000) break;
    }
    // the invoices write the same number as JC-MbtPlt-...
    const numbers = [...cards.keys()].map((c) => c.replace("JC-MBTPLT-", "JC-MbtPlt-"));
    const rows = (await inParts(numbers, 100, async (some) => {
      const out = [];
      for (let from = 0; ; from += 1000) {
        const got = await list(store.client.from("busy_parts").select("id,job_card_no,invoice_date,source_row_key").in("job_card_no", some).order("id").range(from, from + 999), "billed parts");
        out.push(...got);
        if (got.length < 1000) return out;
      }
    })).map((r) => { const k = String(r.source_row_key || "").split("|"); return { card: String(r.job_card_no).toUpperCase(), date: r.invoice_date, part: k[6] || "", qty: Number(k[7]) || 0 }; }).filter((r) => r.part);
    const names = new Map((await inParts([...new Set(rows.map((r) => r.part))], 200, (some) => list(store.client.from("part_master").select("part_number,part_description").in("part_number", some), "part names"))).map((p) => [p.part_number, p.part_description]));
    return { cards, rows: rows.map((r) => ({ ...r, name: names.get(r.part) || null, near: String(cards.get(r.card)?.chassis_number || "").slice(0, 9) === chassis.slice(0, 9) })) };
  }
  let billed = null, accidents = null; // each read once per run
  const familyParts = async () => (billed ||= await billedOn((q) => q.like("chassis_number", `${chassis.slice(0, 6)}%`), 180));

  // Past accident cars of any model that got such a part, for its labour: own family and other models in turn, newest first.
  async function carsWithPart(names) {
    accidents ||= await billedOn((q) => q.eq("sr_type", "Accident"), 150);
    const queues = names.flatMap((n) => {
      const found = [...new Set(accidents.rows.filter((r) => joined(r.name).includes(joined(n))).map((r) => r.card))].map((c) => accidents.cards.get(c)).filter((c) => chassisOf(c.chassis_number) && c.chassis_number !== chassis)
        .sort((a, b) => String(b.closed_date_time).localeCompare(String(a.closed_date_time)));
      const own = (c) => c.chassis_number.startsWith(chassis.slice(0, 6));
      return [found.filter(own), found.filter((c) => !own(c))].map((q) => q.map((c) => c.chassis_number));
    });
    const out = new Set();
    for (let i = 0; queues.some((q) => q[i]); i++) for (const q of queues) if (q[i]) out.add(q[i]);
    return [...out];
  }

  // The newest past accident cars of this variant or family, from our own service data. The DMS is then asked for one
  // exact chassis at a time (seconds); a search for "MAT627*" can take it longer than a minute and then hangs the screen.
  async function pastCars(letters, days, want) {
    const start = chassis.slice(0, letters), since = new Date(now().getTime() - days * 86400_000).toISOString();
    const rows = await list(store.client.from("job_card_closed_data").select("id,chassis_number,closed_date_time").eq("sr_type", "Accident").like("chassis_number", `${start}%`)
      .gte("closed_date_time", since).order("closed_date_time", { ascending: false }).range(0, 199), "job cards");
    return [...new Set(rows.map((r) => chassisOf(r.chassis_number)).filter((c) => c && c !== chassis))].slice(0, want + 5).map((c) => srFields(days + 90, c)); // some are not found in the DMS
  }

  // The model as Tata's job list names it ("Nexon", "Safari 2.0"): one name for all cars with the same start of the chassis.
  async function modelName() {
    const rows = await list(store.client.from("job_card_closed_data").select("id,chassis_number,parent_product_line").like("chassis_number", `${chassis.slice(0, 9)}%`).order("id").range(0, 199), "job cards");
    const names = [...new Set(rows.map((r) => String(r.parent_product_line || "").trim()).filter(Boolean))];
    if (names.length !== 1) throw new Stop("The model name of this car in Tata's job list is not known. Use pv_past_labour.");
    return names[0];
  }
  const hourlyNow = () => hourlyRate(Object.values(past).flatMap((p) => p.jobs));
  const tata = new Map(), prices = new Map(); // answers of this run

  const words = (description) => ({ type: "array", items: { type: "string", minLength: 2, maxLength: 40 }, description });
  return [
    {
      name: "pv_parts_used",
      description: "Part numbers that really fit: parts billed on job cards of the same chassis family, from our own invoices (fast, no DMS). Search by words of the part name, by the start of the part number, or give a part number in together_with to see what is billed on the same cars (clips, brackets, sealant). same_variant_cars counts cars of exactly this variant: prefer those. usual_qty is the middle quantity billed on one car (all its damage together). name null = not in our list: pv_part_prices tells the name. Prices are not given here: read them with pv_part_prices.",
      input_schema: { type: "object", additionalProperties: false, properties: { words: words("Any of these, e.g. BUMPER, TAILGATE, LAMP. English names as Tata writes them."), part_starts_with: { type: "string", pattern: "^[A-Za-z0-9]{3,20}$" }, together_with: { type: "string", pattern: "^[A-Za-z0-9]{5,20}$" } } },
      operation: "read",
      activity: (i) => `look up parts used on this family (${[...(i.words || []), i.part_starts_with, i.together_with].filter(Boolean).join(", ")})`,
      execute: guarded(async ({ words: w, part_starts_with: start, together_with: main }) => {
        if (!w?.length && !start && !main) return { content: "Say which part: words, part_starts_with or together_with.", is_error: true };
        if (!chassis) await dms(findChassis);
        const { cards, rows } = await familyParts();
        const on = main && new Set(rows.filter((r) => r.part === main.toUpperCase()).map((r) => r.card));
        const found = new Map();
        for (const r of rows) {
          if (on && (!on.has(r.card) || r.part === main.toUpperCase())) continue;
          if (start && !r.part.startsWith(start.toUpperCase())) continue;
          if (w?.length && !has([r.name], w)) continue;
          const p = found.get(r.part) || { part_no: r.part, name: r.name, cars: new Set(), near: new Set(), qty: new Map(), last_billed: "" };
          p.cars.add(r.card); if (r.qty > 0) p.qty.set(r.card, (p.qty.get(r.card) || 0) + r.qty); if (r.near) p.near.add(r.card);
          if (r.date > p.last_billed) p.last_billed = r.date;
          found.set(r.part, p);
        }
        const out = [...found.values()].sort((a, b) => b.near.size - a.near.size || b.cars.size - a.cars.size).slice(0, 80).map((p) => ({ part_no: p.part_no, name: p.name, same_variant_cars: p.near.size, family_cars: p.cars.size, usual_qty: middle([...p.qty.values()]), last_billed: p.last_billed }));
        const variant = [...new Set([...cards.values()].filter((c) => String(c.chassis_number).slice(0, 9) === chassis.slice(0, 9)).map((c) => c.product_line).filter(Boolean))];
        return { content: `Chassis ${chassis}, variant ${variant.join(" / ") || "not seen before"}. ${cards.size} job cards of this family were searched${on ? `; ${on.size} of them have ${main}` : ""}. ${found.size} parts found${found.size > 80 ? ", 80 shown: search more narrowly" : ""}.\n${out.map((x) => JSON.stringify(x)).join("\n")}` };
      }),
    },
    {
      name: "pv_part_prices",
      description: "Reads today's price before GST, GST % and HSN of parts from the Tata PV price list in the DMS (read only). Ask everything in ONE call. Each item: an exact part_no, or a part_no with * (e.g. 5464*) plus one word of the name when the number is not known yet. A part found only by its name is not proven to fit: check it with pv_parts_used.",
      input_schema: { type: "object", additionalProperties: false, properties: { items: { type: "array", minItems: 1, items: { type: "object", additionalProperties: false, properties: { part_no: { type: "string", pattern: "^[A-Za-z0-9]{3,20}\\*?$" }, word: { type: "string", pattern: "^[A-Za-z0-9 ,&-]{3,30}$" } }, required: ["part_no"] } } }, required: ["items"] },
      operation: "browser_act",
      activity: ({ items }) => `read ${items?.length ?? 0} part prices in the DMS`,
      execute: guarded(async ({ items }) => {
        const today = inWords(now()), name = (i) => `${i.part_no.toUpperCase()}${i.word ? ` ${i.word.toUpperCase()}` : ""}`;
        const open = () => [...new Map(items.filter((i) => !prices.has(name(i))).map((i) => [name(i), i])).values()];
        let problem = "", later = null;
        if (open().length) await dms(async () => {
          const end = Date.now() + LOOK_MS;
          await step({ step: "screen", name: "Pricing Administration" });
          await step({ step: "link", name: PRICE_LIST });
          for (const i of open()) {
            if (Date.now() > end) break;
            const fields = { Part__: i.part_no.toUpperCase(), ...(i.word ? { Part_Description: `*${i.word.toUpperCase()}*` } : {}) };
            const r = (await step({ step: "query", list: PRICES.list, fields, read: [PRICES] }))[0];
            const rows = i.part_no.endsWith("*") ? r.rows : r.rows.filter((x) => x.Part__ === i.part_no.toUpperCase());
            if (rows.length === 1 && !i.part_no.endsWith("*")) (run.priced ||= new Map()).set(i.part_no.toUpperCase(), rows[0].Part_Description);
            prices.set(name(i), rows.length ? `${i.part_no}${i.word ? ` ${i.word}` : ""}:${r.more ? " (first 10 only, search more narrowly)" : ""}\n${rows.map((x) => JSON.stringify(priceLine(x, today))).join("\n")}` : `${i.part_no}${i.word ? ` ${i.word}` : ""}: not in the price list`);
          }
        }).catch((err) => { if (!items.some((i) => prices.has(name(i)))) throw err; if (err.later) later = err.message; problem = `Stopped: ${String(err.message).split("\n")[0].slice(0, 200)}.`; });
        const left = open();
        return { ...(later ? { later } : {}), content: [...new Set(items.map((i) => prices.get(name(i))).filter(Boolean)), problem, left.length ? `STILL TO READ: ${left.map((i) => i.part_no).join(", ")}. The items above are complete and kept; ask for these again.` : ""].filter(Boolean).join("\n") };
      }),
    },
    {
      name: "pv_tata_labour",
      description: "Tata's OWN job list for exactly this model: job code, billing hours and rate before GST (DMS, read only; 1 to 4 minutes). The first place for every labour and paint line. Ask everything in ONE call. jobs: one or two words of each job, as Tata names it: REAR BUMPER, FRONT BUMPER, BUMPER SENSOR, TAIL GATE, TAILGATE GLASS, TAILGATE HARNESS, SPOILER, REVERSE CAMERA, TAIL LIGHT, HEAD LAMP, BONNET, DOOR GLASS, OUTSIDE MIRROR, WINDSCREEN. Fewer words find more. paint_panels: REAR BUMPER, TAILGATE, QUARTER PANEL; needs paint_type. rate is for one job. Nothing found = Tata has no such job for this model: look in pv_past_labour.",
      input_schema: { type: "object", additionalProperties: false, properties: { jobs: { type: "array", items: { type: "string", minLength: 3, maxLength: 40 } }, paint_panels: { type: "array", items: { type: "string", minLength: 3, maxLength: 40 } }, paint_type: { type: "string", enum: ["solid", "metallic", "pearl"] } } },
      operation: "browser_act",
      activity: ({ jobs = [], paint_panels: p = [] }) => `read ${jobs.length + p.length} jobs in Tata's job list`,
      execute: guarded(async ({ jobs = [], paint_panels: panels = [], paint_type: type }) => {
        if (!jobs.length && !panels.length) return { content: "Say which jobs or paint_panels.", is_error: true };
        if (panels.length && !PAINT[type]) return { content: "Say the paint_type: solid, metallic or pearl.", is_error: true };
        // The workshop is in city class A; the same paint job is in the list for other cities at other prices.
        const asks = [...jobs.map((j) => ({ label: j, fields: { TM_Job_Code: 'NOT LIKE "P*"', TM_Job_Code_Desc: like(j) }, keep: (r) => !isPaint(r.TM_Job_Code) })),
          ...panels.map((j) => ({ label: `paint ${j} (${type})`, fields: { TM_Job_Code: `${PAINT[type]}*`, TM_Job_Code_Desc: `${like(j)} AND LIKE "*CITY A"` }, keep: (r) => /CITY A$/i.test(r.TM_Job_Code_Desc) }))];
        const wrong = asks.find((a) => !a.fields.TM_Job_Code_Desc || a.fields.TM_Job_Code_Desc.length > 120);
        if (wrong) return { content: `"${wrong.label}": use one or two words.`, is_error: true };
        let model = null, problem = "", later = null;
        if (asks.some((a) => !tata.has(a.label))) await dms(async () => {
          const open = asks.filter((a) => !tata.has(a.label));
          await findChassis();
          model = await modelName();
          const end = Date.now() + LOOK_MS;
          if (!hourlyNow()) past.rate = await readCars(await pastCars(6, 120, 4), 4); // only for today's price of an hour
          await step({ step: "screen", name: "Products" });
          await step({ step: "link", name: TATA_LIST });
          const jobsNow = Object.values(past).flatMap((p) => p.jobs);
          const billed = panels.length && !tata.has(LEVEL) && jobsNow.filter((j) => j.family && isPaint(j.TM_Job_Code_Picked) && num(j.TM_Total_Job_Price) > 0).sort((a, b) => b.date.localeCompare(a.date))[0];
          if (billed) open.push({ label: LEVEL, fields: { TM_Job_Code: billed.TM_Job_Code_Picked }, keep: (r) => r.TM_Job_Code === billed.TM_Job_Code_Picked });
          for (const a of open) {
            if (Date.now() > end) { problem = "No time left. Ask again for what is missing."; break; }
            let r = (await step({ step: "query", list: TATA.list, fields: { ...a.fields, TM_Product_Line_Level_1_1: model }, read: [TATA] }))[0];
            const rows = [];
            for (let p = 0; ; p++) {
              if (!r.found || r.missing?.length) throw new Stop("Tata's job list looks different, so nothing was taken from it.");
              rows.push(...r.rows.filter(a.keep));
              if (!r.more || p >= 4) break;
              r = (await step({ step: "next", list: TATA.list, read: [TATA] }))[0];
            }
            tata.set(a.label, { model, rows, more: r.more });
            if (rows.length && a.label !== LEVEL) (run.looked ||= new Set()).add(a.label.replace(/^paint (.*) \(\w+\)$/, "$1"));
          }
        }).catch((err) => { if (!asks.some((a) => tata.has(a.label))) throw err; if (err.later) later = err.message; problem = `Stopped: ${String(err.message).split("\n")[0].slice(0, 200)}. Ask again for what is missing.`; });
        if (!asks.some((a) => tata.has(a.label))) return { content: "Nothing was read yet. Ask again.", is_error: true };
        const hourly = hourlyNow(), today = inWords(now());
        const level = paintLevel(Object.values(past).flatMap((p) => p.jobs), [...tata.values()].flatMap((t) => t.rows));
        const done = asks.filter((a) => tata.has(a.label)).map((a) => {
          const t = tata.get(a.label), lines = tataLines(t.rows, t.model, hourly, today, level);
          return `${a.label}:${t.more ? " (more rows are there: add a word)" : ""}\n${lines.map((x) => JSON.stringify(x)).join("\n") || "not in Tata's list for this model"}`;
        });
        return { ...(later ? { later } : {}), content: `Tata's job list for ${tata.get(asks.find((a) => tata.has(a.label)).label).model}.${hourly ? ` One hour costs Rs. ${hourly.rate} today (${onCard(hourly.sr, hourly.date)}).` : " Today's price of an hour was not found: leave the rates of hourly jobs empty."}\n${done.join("\n")}${problem ? `\n${problem}` : ""}` };
      }),
    },
    {
      name: "pv_past_labour",
      description: "Labour and paint jobs with their job code, hours and rate before GST, read from past accident cars in the DMS, for jobs that pv_tata_labour does not have (read only; 1 to 6 minutes the first time, then kept for this run). Two ways: scope variant or family = the newest cars of this model; with_parts = cars of any model that got such a part, the way to find the labour of changing it. rate is for one job at today's price of an hour. from says how near the past car is. Paint codes: PS solid, PM metallic, PP pearl colour. used_for is what the job was done for.",
      input_schema: { type: "object", additionalProperties: false, properties: { scope: { type: "string", enum: ["variant", "family"] }, with_parts: { type: "array", minItems: 1, items: { type: "string", minLength: 4, maxLength: 40 }, description: "Parts as Tata names them, one entry each, as short as is still clear, e.g. CED TAILGATE, TAILGATE GLASS, BACKLIGHT GLASS (also the rear glass), WHEEL SPAT. Ask all in one call." }, words: words("Show only jobs with any of these words or codes. Leave out to see all."), cars: { type: "integer", minimum: 5, description: "How many past cars to read, 15 if left out." } } },
      operation: "browser_act",
      activity: ({ scope, with_parts: p }) => `read labour of past accident cars (${p?.join(", ") || scope})`,
      execute: guarded(async ({ scope, with_parts: parts, words: w, cars = 15 }) => {
        if (!!scope === !!parts?.length) return { content: "Give scope or with_parts, one of the two.", is_error: true };
        const what = scope || parts.map((p) => p.toUpperCase()).sort().join(", ");
        if (!past[what] || past[what].asked < cars) await dms(async () => {
          if (past[what]?.asked >= cars) return; // the same question was asked twice at once
          await findChassis();
          const searches = scope ? await pastCars(scope === "variant" ? 9 : 6, 120, cars) : (await carsWithPart(parts)).slice(0, cars).map((c) => srFields(210, c));
          past[what] = { asked: cars, ...(await readCars(searches, cars)) };
        });
        const hourly = hourlyNow();
        const lines = labourLines(past[what].jobs, w, hourly);
        return { content: `${past[what].cars} past accident cars read (${what}). ${lines.length} jobs${w?.length ? ` with ${w.join(" / ")}` : ""}.${hourly ? ` One hour costs Rs. ${hourly.rate} today (${onCard(hourly.sr, hourly.date)}).` : ""}${lines.length ? "" : " Try other words, more cars, or with_parts."}\n${lines.slice(0, 120).map((x) => JSON.stringify(x)).join("\n")}` };
      }),
    },
  ];
}
