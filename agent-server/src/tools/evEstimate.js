// Part prices and labour for the EV estimate employee (DBL-0329). docs/ai-os-platform/EV_ESTIMATE_EMPLOYEE.md
//
// Two look-up tools, on top of the shared estimate tools:
//   find_ev_parts   part numbers and prices from our own bills (database, read only)
//   read_ev_labour  job codes, hours and the labour rate from the Tata EV workshop DMS
// The DMS steps are fixed code: sign in, search Job Codes, read the rate list, sign out. The employee gets no
// browser tools, so it can never open or change a job card. Typing is only done in a form the browser host has
// proven to be in search mode; outside search mode these fields are read-only in the DMS.
import { browserSessionId } from "../dmsBrowser.js";
import { createBrowserClient, browserConfig } from "../browser/client.js";
import { browserPolicy } from "./browser.js";
import { estimateTask } from "./bodyshopEstimate.js";
import { parseElement } from "./tmiClaim.js";

const SEARCH_BATCH = 20; // Siebel job-code queries per DMS round; the tool batches larger requests automatically
const MAX_LABOUR_TERMS = 80; // upper bound per tool call (jobs + paint panels)
const MAX_PAGES = 3;
const JOB_COLUMNS = 20;
const CODE = /^[A-Z]{0,2}\d{4,6}[A-Z]?$/i;
const PAINT = { solid: "PS", metallic: "PM", pearl: "PP" };
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const key = (s) => squash(s).toLowerCase();
const number = (s) => { const n = Number(String(s ?? "").replace(/[^0-9.]/g, "")); return /\d/.test(String(s ?? "")) && Number.isFinite(n) ? n : null; };
// All words, in any order. Tata's own lists have "REPLACE REAR BUMBER" (882010), and QTR on one model, QUARTER on another.
const SPELLING = { BUMPER: "BUM*ER", TAILGATE: "TAIL*GATE", QTR: "Q*T*R", QUARTER: "Q*T*R", HEADLAMP: "HEAD*LAMP", HEADLIGHT: "HEAD*L*T", TAILLAMP: "TAIL*LAMP", TAILLIGHT: "TAIL*L*T", FOGLAMP: "FOG*LAMP" };
// Tata's jobs do not name the side ("R/R FRONT FENDER (ONE)") and are not called "replace" or "fit": these words would hide them.
const NOT_IN_LIST = new Set(["LH", "RH", "LEFT", "RIGHT", "REPLACE", "REPLACEMENT", "REMOVE", "REFIT", "FIT", "FITTING", "R", "AND", "ASSY", "ASSEMBLY"]);
export const like = (words) => squash(words).toUpperCase().replace(/[^A-Z0-9 ]/g, " ").trim().split(/\s+/).filter((w, _, all) => w && (!NOT_IN_LIST.has(w) || all.every((x) => NOT_IN_LIST.has(x)))).slice(0, 6).map((w) => `LIKE "*${SPELLING[w] || w}*"`).join(" AND ");
// "Billing Hrs" holds rupees for paint codes and fixed-price jobs (3M restoration "800"); the longest real job is
// a body shell change (601010: 66 hours), the cheapest fixed price seen is Rs. 800.
const isAmount = (r) => /^P[SMP]\d/.test(r.code) || r.billing > 100;
const blank = (name) => /^\d+_s_\d+_l_/.test(name); // an empty Siebel cell shows its own id
class Stop extends Error {}

const cells = (els) => els.filter((e) => e.role === "gridcell").map((e) => (blank(e.name) ? "" : squash(e.name)));
// Rows of the Job Codes list. The columns are checked by their content, so a changed list stops instead of giving wrong numbers.
export function jobRows(els, family) {
  const c = cells(els), rows = [];
  for (let i = 0; i < c.length; i += JOB_COLUMNS) {
    const r = c.slice(i, i + JOB_COLUMNS);
    if (r.length < JOB_COLUMNS || !/^[A-Z0-9][A-Z0-9+.\/-]*$/i.test(r[0]) || key(r[7]) !== key(family)) throw new Stop("The Job Codes list of the DMS looks different, so nothing was taken from it.");
    if (key(r[8]) === "active") rows.push({ code: r[0], desc: r[1], billing: number(r[4]), sac: r[17] || null });
  }
  return rows;
}
export function rateRows(els) {
  const c = cells(els), rates = {};
  for (const [name, label] of [["INSURANCE-PCBU", "Insurance"], ["PAID-PCBU", "Paid"]]) {
    const i = c.indexOf(name);
    const rate = i >= 0 && /^Rs\./.test(c[i + 1] || "") ? number(c[i + 1].replace(/^Rs\./, "")) : null;
    if (rate) rates[label] = rate;
  }
  if (!Object.keys(rates).length) throw new Stop("The labour rate list of the DMS looks different, so no rate was taken from it.");
  return rates;
}

export const evEstimateTask = (agent, task) => agent?.access?.ev_estimate === true && estimateTask(task);

const readPage = (snap) => ({
  url: String(snap?.url || ""), title: squash(snap?.title),
  els: (snap?.frames || []).flatMap((f) => f.elements || []).map(parseElement).filter(Boolean),
  text: squash([...(snap?.frames || []).map((f) => f.text), ...(snap?.dialogs || []).map((d) => d.message)].join(" ")),
});

export function evEstimateTools({ agent, cfg, store, task, clientFactory = createBrowserClient, wait = (ms) => new Promise((r) => setTimeout(r, ms)), today = () => new Date() }) {
  if (!evEstimateTask(agent, task) || !store?.client) return [];
  const lookup = async (args) => {
    const { data, error } = await store.client.rpc("bodyshop_ai_ev_parts", { p_task_id: task.id, ...args });
    if (error) throw new Error(error.message);
    return data;
  };
  const tools = [{
    name: "find_ev_parts",
    description: "Part numbers, HSN and prices before GST for the model of this task's car, from our own bills. Ask for everything in one call. searches: words of the part name, e.g. \"rear bumper\", \"tail lamp LH\" (names use LH / RH; a quarter panel is BODY SIDE OUTER; a bonnet is often HOOD: search both). part_nos: exact numbers. billed_with: part numbers; gives the clips, brackets and sealant billed on the same job cards. rate null = no price known: leave the rate empty.",
    input_schema: {
      type: "object", additionalProperties: false,
      properties: {
        searches: { type: "array", maxItems: 20, items: { type: "string", minLength: 3, maxLength: 80 } },
        part_nos: { type: "array", maxItems: 40, items: { type: "string", minLength: 4, maxLength: 40 } },
        billed_with: { type: "array", maxItems: 5, items: { type: "string", minLength: 4, maxLength: 40 } },
      },
    },
    operation: null,
    activity: ({ searches = [], part_nos = [], billed_with = [] }) => `look up parts: ${[...searches, ...part_nos, ...billed_with.map((p) => `billed with ${p}`)].join(", ").slice(0, 200)}`,
    async execute({ searches = [], part_nos = [], billed_with = [] }) {
      const asks = [
        ...searches.slice(0, 20).map((s) => [`"${s}"`, { p_find: s }]),
        ...(part_nos.length ? [["Part numbers", { p_part_nos: part_nos.slice(0, 40) }]] : []),
        ...billed_with.slice(0, 5).map((p) => [`Billed with ${p}`, { p_billed_with: p }]),
      ];
      if (!asks.length) return { content: "Say what to look for.", is_error: true };
      const out = [];
      let car = null;
      for (const [label, args] of asks) {
        const r = await lookup(args);
        if (!r?.ok) return { content: r?.error || "The look-up did not work.", is_error: true };
        car = r;
        out.push(`${label}:\n${r.parts.length ? r.parts.map((p) => JSON.stringify(p)).join("\n") : "nothing found"}`);
      }
      return { content: `MODEL: ${car.family} / ${car.product_line || "variant not known"}; COLOUR: ${car.colour || "not known"}\njobs_same_type = billed on cars with the same chassis type; jobs_same_model = on this model.\n\n${out.join("\n\n")}` };
    },
  }];

  const conf = browserConfig(cfg);
  const policy = browserPolicy(agent);
  if (!conf || !policy.allowedHosts.length || !policy.startUrl || !policy.loginCredential) return tools;
  const client = clientFactory(conf);
  const id = browserSessionId(agent); // the one browser of this login
  const act = (body) => client.act(id, { ...body, allowedHosts: policy.allowedHosts });
  const look = async () => {
    const p = readPage(await client.snapshot(id));
    if (/session warning|another (siebel )?session is|initiated a siebel session/i.test(p.text)) throw new Stop("The DMS says this login is already in use (Session Warning).");
    if (/\botp\b|one.?time password/i.test(p.text) && p.els.some((e) => /otp|one.?time/i.test(e.name))) throw new Stop("The DMS asks for an OTP. A person has to sign in.");
    return p;
  };
  const until = async (test, what, tries = 14) => {
    for (let i = 0; i < tries; i++) { const p = await look(); if (test(p)) return p; await wait(1500); }
    throw new Stop(`The DMS did not show ${what}.`);
  };
  // Siebel redraws its page: find the element again just before each step.
  const step = async (pick, body, what) => {
    for (let i = 0; ; i++) {
      const p = await until((x) => pick(x.els), what);
      try { return await act({ ...body, ref: pick(p.els).ref }); } catch (err) {
        if (err.status === 409) throw new Stop("A person has taken control of this browser.");
        if (i >= 3) throw new Stop(`The DMS did not take the step "${what}": ${squash(err.message).slice(0, 160)}`);
        await wait(1200);
      }
    }
  };
  const button = (name) => (els) => els.filter((e) => e.role === "button" && e.name === name).pop();
  const box = (name) => (els) => els.find((e) => e.name === name && ["text", "textbox"].includes(e.role) && !e.flags.includes("readonly"));
  const viaSiteMap = async (name, title) => {
    await step((els) => els.find((e) => e.name === "Site Map"), { action: "click" }, "Site Map");
    await step((els) => els.filter((e) => e.role === "link" && e.name === name).pop(), { action: "click" }, name);
    return until((p) => title.test(p.title), name);
  };

  async function signIn() {
    // The login itself is reserved for this task by the runner (dmsSession.js).
    signedIn = true;
    const r = await act({ action: "goto", url: policy.startUrl });
    if (r?.data?.signedIn) return; // continues in the session of the task before
    const p = await until((x) => x.els.some((e) => e.role === "password") || /\bhome\b/i.test(x.title), "its sign-in page");
    if (!p.els.some((e) => e.role === "password")) return;
    const cred = await store.credentialForAgent(policy.loginCredential, agent.id);
    if (!cred?.username || !cred?.secret) throw new Stop("The saved DMS login is incomplete.");
    await act({ action: "login", username: cred.username, password: cred.secret, label: policy.loginCredential, secretHosts: cred.allowed_hosts });
    await until((x) => /\bhome\b/i.test(x.title) && !x.els.some((e) => e.role === "password"), "the home page after sign-in. The login may have been refused");
  }
  // Always sign out: a session left open locks this login for 15-20 minutes. Then give the login back.
  let signedIn = false;
  async function signOut() {
    if (!signedIn) return true;
    let out = false;
    for (let i = 0; i < 2 && !out; i++) {
      await act({ action: "goto", url: new URL("?SWECmd=Logoff", policy.startUrl).href }).catch(() => {});
      out = await until((x) => x.els.some((e) => e.role === "password"), "the sign-in page", 5).then(() => true, () => false);
    }
    return out;
  }

  // The factory colour of this chassis (Vehicles). Only the chassis number is typed, in a form proven to be a search form.
  async function factoryColour(chassis) {
    if (!/^[A-Z0-9]{17}$/.test(chassis)) return null;
    const tab = (els) => els.find((e) => e.name === "Vehicles" && ["tab", "link", "menuitem"].includes(e.role));
    if (!tab((await look()).els)) await step((els) => els.find((e) => e.name === "Site Map"), { action: "click" }, "Site Map"); // not on the home page: a session continued from another task
    await step(tab, { action: "click" }, "Vehicles");
    await step(button("Vehicles:Query"), { action: "click" }, "Vehicles search");
    await until((p) => button("Vehicles:Go")(p.els), "the Vehicles search form");
    await step(box("Chassis No"), { action: "fill", text: chassis, requireQueryMode: true }, "Chassis No");
    await step(button("Vehicles:Go"), { action: "click" }, "Go");
    const field = (p, name) => p.els.filter((e) => e.name === name && e.value).map((e) => squash(e.value));
    const p = await until((x) => !button("Vehicles:Go")(x.els) && field(x, "Chassis No").includes(chassis) && field(x, "Chassis Color").length, "the colour of this chassis", 8);
    const about = field(p, "Long Description").join(" ").match(/body colou?r\s*:?\s*([a-z ]{3,40})/i);
    return { code: field(p, "Chassis Color")[0].slice(0, 60), name: about ? squash(about[1]) : null };
  }

  // One search in Products > All Job Codes. Siebel shows 5 rows at a time.
  async function jobCodes({ code, desc }, family) {
    await step(button("Job Codes:Query"), { action: "click" }, "Job Codes search");
    await until((p) => button("Job Codes:Go")(p.els) && button("Job Codes:Cancel")(p.els), "the Job Codes search form");
    // The first box is typed only while the browser host proves the form is an empty search form.
    await step(box("Job Code Desc"), { action: "fill", text: desc, requireQueryMode: true }, "Job Code Desc");
    if (code) await step(box("Job Code"), { action: "fill", text: code }, "Job Code");
    await step(box("Parent Product Line"), { action: "fill", text: family }, "Parent Product Line");
    await step(button("Job Codes:Go"), { action: "click" }, "Go");
    const rows = new Map();
    let p = await until((x) => /Job Codes/.test(x.title) && !button("Job Codes:Go")(x.els), "the Job Codes list");
    for (let page = 0; ; page++) {
      await wait(1000);
      p = await look();
      for (const r of jobRows(p.els, family)) rows.set(r.code, r);
      if (page >= MAX_PAGES - 1 || !/Job Codes \d+ of \d+\+/.test(p.text)) break;
      const n = rows.size, before = cells(p.els).join("|");
      await step((els) => els.find((e) => e.name === "Next record set"), { action: "click" }, "next rows");
      for (let i = 0; i < 6; i++) { await wait(1000); p = await look(); if (cells(p.els).join("|") !== before) break; }
      for (const r of jobRows(p.els, family)) rows.set(r.code, r);
      if (rows.size === n) break;
    }
    return { rows: [...rows.values()], more: /Job Codes \d+ of \d+\+/.test(p.text) };
  }
  async function labourRates() {
    await viaSiteMap("Rate List", /Rate List Administration/);
    await step((els) => els.filter((e) => e.role !== "presentation" && /^Rate List Line Items/.test(e.name)).pop(), { action: "click" }, "Rate List Line Items");
    const p = await until((x) => /Rate List Line Item/.test(x.title) && x.els.some((e) => e.role === "gridcell"), "the labour rates");
    return { list: p.title.replace(/^.*?:\s*/, ""), rates: rateRows(p.els) };
  }

  tools.push({
    name: "read_ev_labour",
    description: `Job codes, billing hours and the labour rate for this car's model from the Tata DMS (view only; signs in and out by itself). Ask for every job and paint panel in ONE call after you know all the work — the system batches large lists safely. jobs: words of the job, one part per search, e.g. "front bumper", "head lamp", "fog lamp", "DRL", "position lamp" (centre light), "fender", "lower grill", "bonnet". paint_panels: panels to paint, e.g. "REAR BUMPER", "REAR QTR PANEL". The tool finds the factory colour of this chassis and its paint type by itself.`,
    input_schema: {
      type: "object", additionalProperties: false,
      properties: {
        jobs: { type: "array", maxItems: MAX_LABOUR_TERMS, items: { type: "string", minLength: 3, maxLength: 60 } },
        paint_panels: { type: "array", maxItems: MAX_LABOUR_TERMS, items: { type: "string", minLength: 3, maxLength: 60 } },
      },
      required: ["jobs", "paint_panels"],
    },
    operation: "read",
    activity: ({ jobs = [], paint_panels = [] }) => `read labour in the DMS: ${[...jobs, ...paint_panels.map((p) => `paint ${p}`)].join(", ").slice(0, 200)}`,
    async execute({ jobs = [], paint_panels = [] }) {
      if (!jobs.length && !paint_panels.length) return { content: "Say which jobs or panels.", is_error: true };
      if (jobs.length + paint_panels.length > MAX_LABOUR_TERMS) return { content: `At most ${MAX_LABOUR_TERMS} jobs and paint panels in one call.`, is_error: true };
      const car = await lookup({});
      if (!car?.ok) return { content: car?.error || "The car could not be read.", is_error: true };
      const out = [];
      let problem = null, rates = null, paint = null;
      try {
        await signIn();
        if (paint_panels.length) {
          // No colour on the page: go on with the colour of the registration data. A real stop comes back at the next step.
          const seen = await factoryColour(squash(task.input?.chassis).toUpperCase()).catch(() => null);
          const { data, error } = await store.client.rpc("bodyshop_ai_ev_paint", { p_task_id: task.id, p_code: seen?.code ?? null, p_name: seen?.name ?? null });
          if (error || !PAINT[data?.paint_type]) throw new Stop("The paint type of this car could not be looked up.");
          paint = data;
        }
        rates = await labourRates();
        await viaSiteMap("Products", /Job Codes/);
        const asks = [
          ...jobs.map((j) => (CODE.test(j) ? { label: j, code: `${j.toUpperCase()}*`, desc: "*", keep: () => true }
            // paint codes would fill the few rows the DMS shows
            : { label: j, code: 'NOT LIKE "P*"', desc: like(j), keep: (r) => !/^P[SMP]\d/.test(r.code) })),
          // The workshop is in city class A; the same code exists for A+, B and C at other prices.
          ...paint_panels.map((j) => ({ label: `paint ${j}`, code: `${PAINT[paint.paint_type]}*`, desc: `${like(j)} AND LIKE "*CITY A"`, keep: (r) => /CITY A$/.test(r.desc) })),
        ];
        const batches = Math.ceil(asks.length / SEARCH_BATCH) || 0;
        for (let b = 0; b < asks.length; b += SEARCH_BATCH) {
          const slice = asks.slice(b, b + SEARCH_BATCH);
          for (const a of slice) {
            const r = await jobCodes(a, car.family);
            const rows = r.rows.filter(a.keep);
            out.push(`${a.label}:\n${rows.map((x) => JSON.stringify(isAmount(x) ? { job_code: x.code, name: x.desc, amount: x.billing, sac: x.sac } : { job_code: x.code, name: x.desc, hours: x.billing, sac: x.sac })).join("\n") || "no job code found"}${r.more ? "\n(there are more rows: search with more words if the right one is missing)" : ""}`);
          }
        }
        if (batches > 1 && out.length) out.unshift(`(read ${asks.length} job searches in ${batches} DMS batches)`);
      } catch (err) {
        problem = err instanceof Stop ? err.message : `The DMS could not be read: ${squash(err.message).slice(0, 200)}`;
      }
      const left = await signOut();
      const day = today().toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
      const text = [
        rates ? `LABOUR RATE per hour (${rates.list}): ${Object.entries(rates.rates).map(([k, v]) => `${k} Rs. ${v}`).join(", ")}` : "",
        paint ? `COLOUR: ${paint.colour || "not known"} (${paint.colour_from}). PAINT TYPE: ${paint.paint_type}. ${paint.why} Write colour and paint type in the note. rate_source of every paint line: "DMS job codes, ${day}; ${paint.sure ? `${paint.paint_type} paint` : `paint type ${paint.paint_type} not confirmed, please check`}".` : "",
        ...out,
        out.length ? `rate_source to use: "DMS job codes and rate list, ${day}". Labour: qty = hours, rate = the hourly rate. A row with amount (paint, fixed-price jobs) is already in rupees: qty 1, rate = amount.` : "",
        problem ? `NOT FINISHED: ${problem} You may try once more later; after that leave the missing labour rates empty and say it in the note.` : "",
        left ? "" : "The DMS sign-out was not confirmed: do not call this tool again.",
      ].filter(Boolean).join("\n\n");
      return { content: text, ...(problem && !out.length ? { is_error: true } : {}) };
    },
  });
  return tools;
}
