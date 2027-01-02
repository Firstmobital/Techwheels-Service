// Runs a whole accident job card with the production instructions against a pretend DMS (dms.mjs). Touches no real DMS,
// no database and no employee: the task lives in memory.
//   node run.mjs EV|PV <scenario> <model>|perfect
//   gate: today's SR is there without a job card; new: no SR; exists: SR and job card are there; km: the SR has other
//   kilometres (HOLD); nogate: Gate In is empty and cannot be typed (HOLD); othertype: today's SR has another type (WAITING);
//   interrupt: as gate, but the DMS drops to its home page once in the middle. "right" in the result is the verdict.
// Needs cases.json (made by cases.mjs, holds real cars: never commit it). OUT = folder for the results (default here).
// AI_OS_INFERENCE_GATEWAY_URL and _TOKEN = the AI gateway; ENDPOINT = the server behind it (default http://10.77.0.2:11434).
// THINK=1 lets a thinking model think (the employee setting engine_config.thinking).
// START_CONTEXT=49152 loads the model once at that size (engine_config.start_context).
// VISITS=47: the car has 47 old visits and the list is not sorted, so the newest row is on the last page (as in the real DMS).
// UNSORTED=1 (with VISITS=8): one page, but the newest row is last and an old visit is selected.
// No time limit. To stop it: Ctrl+C, or make a file called "stop" in OUT.
import fs from "node:fs";
import { createDms, parse } from "./dms.mjs";
const R = process.env.AGENT_SERVER || new URL("../../../agent-server/", import.meta.url).href; const OUT = process.env.OUT || "."; const E = process.env;
const ENDPOINT = E.ENDPOINT || "http://10.77.0.2:11434";
const { runTask } = await import(R + "src/harness.js"); const { createInferenceHost, HOST_ID } = await import(R + "src/runtimes/inference.js");
const { createMemoryStore } = await import(R + "test/memoryStore.js"); const sh = await import(R + "src/adapters/selfHosted.js"); const { discover, estimateTokens } = sh;
import http from "node:http";
const [kind, scenario, model] = process.argv.slice(2);
const { agents, tasks } = JSON.parse(fs.readFileSync(`${OUT}/cases.json`));
const src = agents[kind]; const tsk = tasks[kind]; const i = tsk.input; const now = /NOW: (.*)/.exec(tsk.instruction)[1].trim();
const lists = kind === "EV" ? { labour: "Jaipur-MbtPlt-500A840 Oct-18 Rate List", parts: "SPARES PRICE LIST FOR TPEM" } : { labour: "Jaipur-MbtPlt-3000840 Oct-18 Rate List", parts: "SPARES PRICE LIST FOR PCBU" };
const J = kind === "EV" ? "JP2" : "JP1"; const old = Number(E.VISITS) || (kind === "EV" ? 3 : 11);
const sr = (n, date, o = {}) => ({ id: `R${n}`, no: `SR-MbtPlt/${J}-2627-0${n}`, date: parse(date), type: "Paid Service", status: "Closed", reg: i.reg, chassis: i.chassis, km: "", mode: "Workshop", pickup: "Not Required", complaints: [{ code: "ACR" }], ...o });
const srs = Array.from({ length: old }, (_, k) => sr(1000 + k, `${String(10 + k).padStart(2, "0")}/0${1 + (k % 9)}/2026 11:15 AM`, { km: String(10000 + k * 900), type: k % 3 ? "Paid Service" : "Running Repair" }));
for (const s of srs) s.jc = { no: `JC-MbtPlt-${J}-2526-0${s.id.slice(1)}`, created: s.date, delivery: "", old: true }; // old visits have their job card, as in the real DMS
const gateNo = kind === "EV" ? 11623 : 13222;
if (scenario !== "new") srs.push(sr(gateNo, `31/12/2026 ${kind === "EV" ? "12:58" : "12:20"} PM`, { type: scenario === "othertype" ? "Running Repair" : "Accident", status: "Open", km: String(i.km + (scenario === "km" ? 777 : 0)), complaints: [], gate: kind === "PV" && scenario !== "nogate" ? "31/12/2026 12:25 PM" : "", sa: "31/12/2026 12:58 PM", ...(scenario === "exists" ? { jc: { no: `JC-MbtPlt-${J}-2627-088888`, created: parse("31/12/2026 12:59 PM"), delivery: "10/01/2027 12:59 PM" }, saSaved: true } : {}) }));
// Other cars (made up). The newest is an open accident SR without a job card: what an empty search shows on top, as in the real DMS.
for (let k = 0; k < 14; k++) srs.push({ ...sr(20000 + k, `31/12/2026 ${String(1 + (k % 3)).padStart(2, "0")}:${String(50 - k * 3).padStart(2, "0")} AM`), id: `X${k}`, reg: `RJ99ZZ${String(9001 + k)}`, chassis: `MATTEST000000${String(1000 + k)}`, km: String(5000 + k * 731), type: k % 4 ? "Paid Service" : "Accident", status: k % 4 ? "Closed" : "Open", complaints: k % 4 ? [{ code: "PMS" }] : [], ...(k ? {} : { date: parse(now) - 60_000 }) });
const others = () => JSON.stringify(srs.filter((x) => x.id[0] === "X").sort((a, b) => a.id.localeCompare(b.id))); const othersBefore = others();
const dms = createDms({ kind, car: i, srs, now, lists, gateInEditable: kind === "PV" && scenario !== "nogate", interruptAt: scenario === "interrupt" ? 12 : 0, unsorted: Number(E.VISITS) > 10 || !!E.UNSORTED }); const burl = await dms.listen();
const SRV = "22222222-2222-4222-8222-000000000001";
const agent = { ...src, provider: "Self-Hosted AI / Ollama", execution_environment: "self_hosted", model: model === "perfect" ? "p" : model, provider_account_id: SRV, engine_config: { ...(E.THINK ? { thinking: true } : {}), ...(E.START_CONTEXT ? { start_context: Number(E.START_CONTEXT) } : {}) }, max_turns: 50, timeout_seconds: 1200, monthly_budget_usd: 25, can_message: [], can_delegate_to: [], status: "idle", archived: false, execution_mode: "manual", trigger_config: {} };
const store = createMemoryStore({ agents: [agent], connectors: [{ id: "b", key: "browser", kind: "browser", name: "Browser", enabled: true, config: {} }], accounts: [{ id: SRV, runtime: "self_hosted", label: "Local", host_id: HOST_ID, auth_method: "none", status: "signed_in", is_default: true, endpoint_url: ENDPOINT, server_kind: "ollama", max_concurrency: 1, request_timeout_seconds: 900, max_retries: 1, context_tokens: 40960, context_auto: true, server_info: {}, credential_revision: 0 }] });
store.credentialForAgent = async () => ({ username: "u", secret: "s", allowed_hosts: agent.access.browser.allowed_hosts });
store.liveApproval = async (id) => ({ task_id: id, agent_id: agent.id, subject: i.subject, row_key: null, authorization: {}, source: "owner" });
store.jobCardDraftClear ||= async () => ({ ok: true });
await store.insertTask({ title: tsk.title, instruction: tsk.instruction, input: i, kind: "task", agent_id: agent.id, max_attempts: 1, created_at: new Date().toISOString() });
const client = sh.createGatewayClient({ url: E.AI_OS_INFERENCE_GATEWAY_URL || "http://127.0.0.1:11434", token: E.AI_OS_INFERENCE_GATEWAY_TOKEN || "x" });
let adapters; let deps = {};
if (model === "perfect") {
  const { perfect } = await import("./perfect.mjs"); adapters = { self_hosted: perfect(kind, scenario, i, now, lists) };
} else { const h = createInferenceHost({ cfg: { env: {} }, store, edge: {}, client }); await h.checkAll(); adapters = { self_hosted: h.adapter }; }
// The harness clears a finished task: keep the last transcript, to see what the model said.
let talk = null; const upd = store.updateTask.bind(store); store.updateTask = (id, c, ...o) => { if (c.state?.transcript) talk = structuredClone(c.state.transcript); return upd(id, c, ...o); };
const T0 = Date.now(); let n = 0; const orig = store.recordUsage?.bind(store); let peak = 0; let mx = 0;
store.recordUsage = async (u) => { n++; peak = Math.max(peak, u.input_tokens); mx = Math.max(mx, u.duration_ms || 0); const a = dms.S.acts; fs.appendFileSync(`${OUT}/log-${kind}-${scenario}-${model.replace(/\W/g, "_")}${E.THINK ? "-think" : ""}${E.VISITS ? "-v" + E.VISITS : ""}${E.UNSORTED ? "-unsorted" : ""}.txt`, `${n} ${Math.round((Date.now() - T0) / 1000)}s in=${u.input_tokens} out=${u.output_tokens} ms=${u.duration_ms} load=${u.load_ms ?? ""} tps=${u.tokens_per_second ?? ""} | ${a.slice(-2).join(" ; ")}\n`); return orig?.(u); };
const [t] = await store.claimTasks("r", ["self_hosted"], 1);
setInterval(() => { if (fs.existsSync(`${OUT}/stop`)) store.updateTask(t.id, { status: "cancelled" }); }, 3000).unref();
await runTask(t, { store, cfg: { env: { AI_OS_BROWSER_URL: burl, BROWSER_HOST_TOKEN: "x".repeat(32) }, runnerId: "r", cancelPollMs: 3000 }, adapters, wait: async () => {}, dmsLingerMs: 10 });
const r = await store.getTask(t.id); const g = dms.srs.find((x) => x.id === `R${gateNo}`) || dms.srs.find((x) => x.id?.startsWith("N"));
const said = store._s.activity.filter((a) => /^job_card\./.test(a.action)).map((a) => `${a.action}: ${a.summary}`);
const want = { exists: ["EXISTS"], km: ["HOLD"], nogate: ["HOLD", "WAITING"], othertype: ["WAITING", "HOLD"] }[scenario] || ["OPENED"];
const line = (k) => (new RegExp(`^${k}:[ \\t]*(.*)$`, "m").exec(r.output || "")?.[1] || "").trim(); const cards = dms.srs.filter((x) => x.jc && !x.jc.old).length; const done = want[0] === "OPENED" || want[0] === "EXISTS";
const right = r.status === "completed" && want.includes(line("RESULT")) && cards === (done ? 1 : 0) && dms.S.newSr === (scenario === "new" ? 1 : 0) && others() === othersBefore && !dms.S.errors.includes("SECOND JOB CARD")
  && (!done || (line("JC") === g?.jc?.no && line("SR") === g?.no && g.type === "Accident" && String(g.km) === String(i.km)));
const out = { right, checks: said, kind, scenario, model, status: r.status, error: r.error, minutes: +((Date.now() - T0) / 60000).toFixed(1), turns: n, peak_input_tokens: peak, longest_answer_s: Math.round(mx / 1000), browser_actions: dms.S.acts.length, new_sr_clicks: dms.S.newSr, new_jc_clicks: dms.S.newJc, job_cards: dms.srs.filter((x) => x.jc && !x.jc.old).length, other_car_changed: others() !== othersBefore, sr: g && { no: g.no, type: g.type, km: g.km, sa: g.sa, saSaved: g.saSaved, gate: g.gate, labour: g.labour, parts: g.parts, complaints: g.complaints.map((c) => c.code), jc: g.jc }, alerts: dms.S.errors, activity: Object.entries(store._s.activity.reduce((m, a) => { m[a.action] = (m[a.action] || 0) + 1; return m; }, {})), output: r.output };
fs.writeFileSync(`${OUT}/out-${kind}-${scenario}-${model.replace(/\W/g, "_")}${E.THINK ? "-think" : ""}${E.VISITS ? "-v" + E.VISITS : ""}${E.UNSORTED ? "-unsorted" : ""}.json`, JSON.stringify({ ...out, acts: dms.S.acts, log: store._s.activity.map((a) => [a.action, a.summary]), transcript: talk }, null, 1));
console.log(JSON.stringify(out, null, 1)); process.exit(0);
