// The policy for employees on our own AI servers: nothing ends a task by count, clock or size (src/selfHostedPolicy.js).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createMemoryStore, makeAgent } from "./memoryStore.js";
import { buildSystemPrompt, runTask } from "../src/harness.js";
import { contextFor, createGatewayClient, endless, foldStream, forgetMemory, InferenceError, plainRefs, runTurn } from "../src/adapters/selfHosted.js";
import { foreignJobCard, heldBrowserCalls, madeUpNumbers, modelView, plainResult, nextCompaction, noteStep, outlinePage } from "../src/selfHostedPolicy.js";
import { formatSnapshot } from "../src/tools/browser.js";
import { textLimit } from "../src/selfHostedPolicy.js";

const PROVIDER = "Self-Hosted AI / Ollama";
const local = (over = {}) => makeAgent({ provider: PROVIDER, execution_environment: "self_hosted", model: "qwen3:4b-instruct", tools: ["browser"], max_turns: 3, timeout_seconds: 10, ...over });
const call = (name, input = {}, id) => ({ id: id || `c${Math.random()}`, name, input });
const ans = (...calls) => ({ text: "", toolCalls: calls, stop: "tool_use", model: "m", usage: { cost_usd: 0 } });
const done = (text) => ({ text, toolCalls: [], stop: "end", model: "m", usage: { cost_usd: 0 } });

// Runs one task with an adapter given as (turn number, request) => answer or thrown error.
async function run(agent, turn, { tools = {}, task = {}, deps = {} } = {}) {
  const store = createMemoryStore({ agents: [agent] });
  const seen = [];
  const adapter = { async complete(req) { if (seen.length > 1) seen[seen.length - 1].transcript = null; seen.push({ transcript: structuredClone(req.transcript), system: req.system, maxTokens: req.maxTokens }); return turn(seen.length, req); } };
  await store.insertTask({ title: "T", instruction: "Do it", kind: "task", agent_id: agent.id, max_attempts: 1, created_at: new Date().toISOString(), ...task });
  const [t] = await store.claimTasks("r", [agent.execution_environment], 1);
  await runTask(t, { store, cfg: { env: {}, cancelPollMs: 5 }, adapters: new Proxy({}, { get: () => adapter }), cliAdapter: adapter, engine: () => adapter,
    buildTools: async () => Object.entries(tools).map(([name, execute]) => ({ name, description: name, input_schema: { type: "object" }, operation: null, execute })), ...deps });
  return { t: await store.getTask(t.id), seen, store, acts: (a) => store._s.activity.filter((x) => x.action === a) };
}

test("instructions, room rules, knowledge and chat go to the model in full; other providers keep their limits", () => {
  const agent = local({ instructions: `${"rule ".repeat(8000)}LAST RULE` });
  const kb = [{ title: "SOP", kind: "sop", scope: "global", content: `${"step ".repeat(9000)}LAST STEP` }];
  const room = { name: "R", instructions: `${"room ".repeat(4000)}LAST ROOM` };
  const p = buildSystemPrompt(agent, {}, kb, new Date(), { room });
  for (const s of ["LAST RULE", "LAST STEP", "LAST ROOM"]) assert.ok(p.includes(s), s);
  const other = buildSystemPrompt({ ...agent, provider: "Cursor" }, {}, kb, new Date(), { room });
  assert.ok(other.includes("LAST RULE") && !other.includes("LAST STEP") && !other.includes("LAST ROOM"));
});

test("a page reaches the model whole; other providers keep the short form", () => {
  const snap = { url: "u", title: "t", pages: 1, frames: [{ frame: 0, elements: Array.from({ length: 3000 }, (_, i) => `[0-${i}] gridcell "row ${i}"`), text: "END" }] };
  assert.ok(formatSnapshot(snap, textLimit(local())).includes("row 2999"));
  assert.ok(!formatSnapshot(snap).includes("row 2999"));
});

test("300 turns with new results, far over max_turns and timeout_seconds, run to the end; the history is never cut", async () => {
  let now = Date.now(); const real = Date.now; Date.now = () => (now += 20_000); // each look at the clock costs 20 s
  try {
    const { t, seen, acts } = await run(local(), (n) => (n <= 300 ? ans(call("browser_snapshot", { n })) : done("RESULT: OPENED")),
      { tools: { browser_snapshot: async ({ n }) => ({ content: `page ${n} ${"x".repeat(3000)} end${n}` }) } });
    assert.equal(t.status, "completed", t.error);
    assert.equal(t.result.turns, 301);
    assert.ok(seen.every((r) => r.maxTokens === null));
    const last = JSON.stringify(seen.at(-1).transcript);
    for (const n of [1, 150, 300]) assert.ok(last.includes(`end${n}`), `page ${n} is whole`);
    assert.equal(acts("task.no_progress").length, 0);
  } finally { Date.now = real; }
});

test("other providers still stop at their own turns and time", async () => {
  const cursor = makeAgent({ max_turns: 3 });
  const { t } = await run(cursor, (n) => ans(call("look", { n })), { tools: { look: async ({ n }) => ({ content: `r${n}` }) } });
  assert.equal(t.status, "failed");
  assert.match(t.error, /Stopped after 3 turns/);
});

test("going round in circles: told, then stopped with the reason; one new result clears the count", async () => {
  const same = { browser_click: async () => ({ content: "Clicked." }) };
  const r = await run(local(), () => ans(call("browser_click", { ref: "0-5" })), { tools: same });
  assert.equal(r.t.status, "failed");
  assert.match(r.t.error, /went round in circles.*browser_click/);
  assert.equal(r.acts("task.no_progress").length, 3);
  assert.match(JSON.stringify(r.seen.at(-1).transcript), /brought nothing new/);
  const state = {};
  const step = (content, ref = 1) => noteStep(state, call("browser_snapshot", { ref }), { content });
  for (let i = 0; i < 20; i++) step("page A");
  assert.equal(state.steps.repeats, 19);
  assert.equal(step("page B").repeats, 0);
  // The random frame id and time stamps are not "new"; waiting is not a repeat.
  step("BEGIN UNTRUSTED CONTENT ab12 ts=1767170000000"); assert.equal(step("BEGIN UNTRUSTED CONTENT cd34 ts=1767170009999").repeats, 1);
  assert.equal(noteStep(state, call("browser_wait", { seconds: 5 }), { content: "Waited" }).repeats, 1);
});

test("several calls in one answer: none is lost, a second browser action waits for the new page", async () => {
  const ran = [];
  const tool = (name) => async () => { ran.push(name); return { content: name }; };
  const { t, seen } = await run(local(), (n) => (n === 1 ? ans(call("browser_snapshot")) : n === 2 ? ans(call("look", {}, "a"), call("browser_click", { ref: "0-1" }, "b"), call("browser_click", { ref: "0-2" }, "c"), call("browser_snapshot", {}, "d")) : done("ok")),
    { tools: { look: tool("look"), browser_click: tool("click"), browser_snapshot: async () => { ran.push("snap"); return { content: page(1) }; } } });
  assert.equal(t.status, "completed");
  assert.deepEqual(ran, ["snap", "look", "click", "snap"]);
  const results = seen.at(-1).transcript.at(-1).results;
  assert.deepEqual(results.map((r) => r.id), ["a", "b", "c", "d"]);
  assert.match(results[2].content, /^Not run/);
  assert.deepEqual([...heldBrowserCalls([call("browser_wait"), call("browser_fill", {}, "x"), call("browser_press_key", {}, "y")]).keys()], ["y"]);
});

const page = (n) => `URL: https://dms/${n}\nTitle: Page ${n}\nBEGIN UNTRUSTED CONTENT ab\n[0-1] textbox "Chassis" value="MAT${n}"\n[0-2] button "New"\n${"filler ".repeat(500)}\nEND UNTRUSTED CONTENT ab`;
test("a full model: the saved work stays whole, only old pages are sent short and say so, and the task goes on", async () => {
  let full = 0;
  const { t, seen, acts, store } = await run(local({ instructions: "KEEP THIS RULE" }), (n, req) => {
    if (JSON.stringify(req.transcript).length > 30_000) { full += 1; throw new InferenceError("too_long", "Server 01"); }
    return full && req.transcript.length > 30 ? done("RESULT: OPENED") : ans(call(n % 4 === 0 ? "browser_click" : "browser_snapshot", { n }));
  }, { tools: { browser_snapshot: async ({ n }) => ({ content: page(n) }), browser_click: async ({ n }) => ({ content: `Clicked New number ${n}` }) } });
  assert.equal(t.status, "completed", t.error);
  assert.ok(full >= 1);
  assert.ok(acts("context.compacted").length >= 1);
  const last = JSON.stringify(seen.at(-1).transcript);
  assert.match(last, /an older view of a page, shortened because the model is full/);
  assert.match(last, /Chassis.*MAT1/, "values read from old pages stay");
  assert.match(last, /Clicked New number 4/, "every action stays");
  assert.ok(seen.at(-1).system.includes("KEEP THIS RULE"));
  assert.ok(!acts("context.compacted").some((x) => !x.detail.before));
  assert.ok(store);
});

test("what is shortened, step by step, and an honest end when nothing more may go", () => {
  const T = [{ role: "user", text: "task" }];
  for (let i = 0; i < 5; i++) T.push({ role: "assistant", tool_calls: [] }, { role: "tool", results: [{ id: `${i}`, name: "browser_snapshot", content: page(i) }] });
  const one = nextCompaction(T, null); assert.equal(one.level, 1);
  const v = modelView(T, one);
  assert.equal(v.at(-1).results[0].content, page(4)); assert.equal(v.at(-3).results[0].content, page(3));
  assert.ok(outlinePage(page(0)).includes('value="MAT0"') && !outlinePage(page(0)).includes("[0-1]"));
  const two = nextCompaction(T, one); assert.equal(two.level, 2);
  assert.equal(nextCompaction(T, two), null);
  assert.equal(T[2].results[0].content, page(0), "the saved transcript is untouched");
});

test("a text that can never fit fails clearly, not silently", async () => {
  const { t } = await run(local(), () => { throw new InferenceError("too_long", "Server 01", { detail: "this task needs about 300000 tokens and m can hold 262144" }); });
  assert.equal(t.status, "failed"); assert.match(t.error, /300000 tokens and m can hold 262144/);
});

test("a lost server: the task keeps its place for days and goes on", async () => {
  const agent = local();
  const { t } = await run(agent, () => { throw Object.assign(new InferenceError("server_lost", "Server 01"), { waitForServer: true }); }, { task: { created_at: new Date(Date.now() - 5 * 86_400_000).toISOString() } });
  assert.equal(t.status, "queued"); assert.ok(t.state.waiting_since);
});

test("a task from before this policy gets its instructions whole when it goes on", async () => {
  const { t, seen } = await run(local({ instructions: "KEEP THIS RULE" }), () => done("ok"), { task: { state: { transcript: [{ role: "user", text: "go on" }], turns: 60, spent: 0, system: "cut", tools: [], today: "x", elapsed_ms: 9e6 } } });
  assert.equal(t.status, "completed", t.error); assert.ok(seen[0].system.includes("KEEP THIS RULE"));
});

test("cancel stops a running answer at once", async () => {
  const agent = local(); let aborted = false;
  const store = createMemoryStore({ agents: [agent] });
  await store.insertTask({ title: "T", instruction: "x", kind: "task", agent_id: agent.id, max_attempts: 1, created_at: new Date().toISOString() });
  const [t] = await store.claimTasks("r", ["self_hosted"], 1);
  const adapter = { complete: ({ signal }) => new Promise((_, no) => signal.addEventListener("abort", () => { aborted = true; no(signal.reason); })) };
  const alive = setInterval(() => {}, 50);
  const p = runTask(t, { store, cfg: { env: {}, cancelPollMs: 5 }, adapters: { self_hosted: adapter }, buildTools: async () => [] });
  await new Promise((r) => setTimeout(r, 30));
  await store.updateTask(t.id, { status: "cancelled" });
  await p; clearInterval(alive);
  assert.ok(aborted); assert.equal((await store.getTask(t.id)).status, "cancelled");
});

// ── The connection to Ollama ────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ollama(chat, { alive = () => true } = {}) {
  const got = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => {
      if (req.url === "/api/version") { if (!alive()) return req.socket.destroy(); res.writeHead(200, { "content-type": "application/json" }); return res.end('{"version":"0.40.26"}'); }
      const body = JSON.parse(b); got.push({ body, headers: req.headers }); chat(body, res, got.length);
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const client = createGatewayClient({ url: `http://127.0.0.1:${srv.address().port}`, token: "t" });
  const server = (over = {}) => ({ id: `s${srv.address().port}`, label: "Server 01", endpoint_url: "http://10.77.0.2:11434", server_kind: "ollama", max_concurrency: 1, request_timeout_seconds: 10, max_retries: 0, context_tokens: 8192, context_auto: true, server_info: { models: { m: { chat: true, tools: true, context: 40960 } } }, ...over });
  const states = [];
  const turn = (over = {}, srvOver = {}) => runTurn(client, server(srvOver), { model: "m", system: "s", transcript: [{ role: "user", text: "hi" }], tools: [], maxTokens: null, probeMs: 25, onState: (s) => states.push(s.phase), ...over });
  return { got, states, turn, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const line = (res, o) => res.write(`${JSON.stringify(o)}\n`);
const end = (res, over = {}) => { line(res, { model: "m", message: { content: "" }, done: true, done_reason: "stop", prompt_eval_count: 1500, eval_count: 5, eval_duration: 1e9, ...over }); res.end(); };

test("an answer has no clock: long silence with a healthy server is waited out, then streamed", async () => {
  const o = await ollama(async (_b, res) => { res.writeHead(200); res.flushHeaders(); await sleep(400); for (const w of ["All ", "done"]) line(res, { message: { content: w } }); await sleep(60); line(res, { message: { content: "", tool_calls: [{ function: { name: "go", arguments: { a: 1 } } }] } }); end(res); });
  const r = await o.turn(); o.close();
  assert.equal(r.text, "All done"); assert.deepEqual(r.toolCalls.map((c) => [c.name, c.input]), [["go", { a: 1 }]]);
  assert.ok(o.states.filter((s) => s === "reading").length > 3); assert.ok(o.states.includes("writing")); assert.ok(!o.states.includes("disconnected"));
  const { body, headers } = o.got[0];
  assert.equal(body.options.num_predict, -1); assert.equal(body.truncate, false); assert.equal(body.shift, false); assert.equal(body.stream, true);
  assert.equal("num_gpu" in body.options, false, "Ollama shares the model between GPU, CPU and RAM by itself");
  assert.equal(headers["x-tw-timeout-ms"], "none"); assert.equal(headers["x-tw-queue-timeout-ms"], "none");
});

test("queued, working and gone are different things", async () => {
  let up = true; let first;
  const o = await ollama((_b, res, n) => { if (n === 1) first = res; }, { alive: () => up });
  const a = o.turn(); await sleep(60);
  const own = []; const b = o.turn({ onState: (s) => own.push(s.phase) }); await sleep(60);
  assert.equal(own[0], "queued"); assert.ok(!own.includes("reading"));
  first.writeHead(200); end(first, { message: { content: "ok" } });
  assert.equal((await a).text, "ok"); await sleep(60);
  assert.equal(own.at(-1), "reading");
  up = false;
  await assert.rejects(b, (e) => e.code === "server_lost" && e.kind === "network" && e.unavailable);
  assert.ok(own.includes("disconnected")); o.close();
});

test("the gateway says when the other CRM has the server: that is queued, not working", async () => {
  let state = "queued"; let first;
  const srv = http.createServer((req, res) => {
    if (req.url === "/api/version") { res.writeHead(200, { "x-tw-request-state": req.headers["x-tw-request-id"] === first?.id ? state : "none" }); return res.end("{}"); }
    first = { id: req.headers["x-tw-request-id"], res }; req.resume();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const client = createGatewayClient({ url: `http://127.0.0.1:${srv.address().port}`, token: "t" });
  const seen = [];
  const p = runTurn(client, { id: "gw", label: "S", endpoint_url: "http://10.77.0.2:11434", server_kind: "ollama", max_concurrency: 1, context_tokens: 8192, server_info: { models: { m: { chat: true, context: 8192 } } } },
    { model: "m", system: "s", transcript: [{ role: "user", text: "hi" }], probeMs: 20, onState: (s) => seen.push(s.phase) });
  await sleep(70); assert.equal(seen.at(-1), "queued");
  state = "running"; await sleep(60); assert.equal(seen.at(-1), "reading");
  first.res.end('{"message":{"content":"ok"},"done":true}');
  assert.equal((await p).text, "ok"); srv.closeAllConnections(); srv.close();
});

test("a stream that breaks off is a lost connection, never a short answer", async () => {
  const o = await ollama((_b, res) => { res.writeHead(200); line(res, { message: { content: "RESULT: OPE" }, done: false }); setTimeout(() => res.end(), 10); });
  await assert.rejects(o.turn(), (e) => e.code === "server_lost"); o.close();
});

test("endless repetition is a model fault, found without a length limit", async () => {
  assert.ok(endless("Let me check again. ".repeat(400))); assert.ok(endless("a".repeat(5000)));
  assert.ok(!endless(Array.from({ length: 900 }, (_, i) => `row ${i}: chassis MAT${i * 7}`).join("\n")));
  assert.ok(!endless(`${"abc ".repeat(300)}`));
  const o = await ollama(async (_b, res) => { res.writeHead(200); while (!res.destroyed) { line(res, { message: { content: "I will click New. ".repeat(20) }, done: false }); await sleep(1); } });
  await assert.rejects(o.turn(), (e) => e.code === "model_loop" && e.kind === "model"); o.close();
});

test("context follows the model: grows when full, falls back when memory is short, refuses only at the real end", async () => {
  forgetMemory();
  const big = { models: { m: { chat: true, tools: true, context: 262144 } } };
  const s = { id: "x", context_auto: true, context_tokens: 8192 };
  assert.equal(contextFor(s, "m", { context: 262144 }, 1000), 8192);
  assert.equal(contextFor(s, "m", { context: 262144 }, 50_000), 65536);
  assert.equal(contextFor(s, "m", { context: 40960 }, 12_400), 24576, "no more than needed: it costs speed");
  assert.equal(contextFor(s, "m", { context: 40960 }, 39_000), 40960);
  assert.equal(contextFor(s, "m", { context: 262144 }, 1000, 65536), 65536, "never smaller within a task");
  assert.equal(contextFor({ ...s, context_auto: false, context_tokens: 32768 }, "m", { context: 262144 }, 1000), 32768, "a person's fixed size is kept");
  // Full while writing: the same turn with more room; the half answer is not used.
  let o = await ollama((b, res) => { res.writeHead(200); end(res, b.options.num_ctx < 32768 ? { message: { content: "half" }, done_reason: "length" } : { message: { content: "whole" } }); });
  assert.equal((await o.turn()).text, "whole"); assert.deepEqual(o.got.map((g) => g.body.options.num_ctx), [8192, 16384, 32768]); o.close();
  // Ollama's own words for "too long" (0.40.26), up to the model's end.
  const refuse = (res, status, error) => { res.writeHead(status); res.end(JSON.stringify({ error })); };
  o = await ollama((_b, res) => refuse(res, 400, "the prompt is longer than the context length currently available to the model; shorten the prompt"));
  await assert.rejects(o.turn(), (e) => e.code === "too_long" && /can hold 40960/.test(e.message)); assert.equal(o.got.at(-1).body.options.num_ctx, 40960); o.close();
  // Not enough memory: half the size, remembered for the next turns.
  o = await ollama((b, res) => { if (b.options.num_ctx > 32768) return refuse(res, 500, "llama-server process has terminated: insufficient memory (attempted to allocate 36864.00 MB)"); res.writeHead(200); end(res, { message: { content: "fits" } }); });
  const r = await o.turn({ context: 262144 }, { server_info: big });
  assert.equal(r.text, "fits"); assert.equal(r.context, 32768 >= r.context ? r.context : 0);
  o.close(); forgetMemory();
});

test("a whole reply from a gateway that does not stream works the same", async () => {
  const o = await ollama((_b, res) => { res.writeHead(200); res.end(JSON.stringify({ model: "m", message: { content: "OK" }, done: true, done_reason: "stop" })); });
  assert.equal((await o.turn()).text, "OK"); o.close();
  assert.equal(foldStream('{"message":{"content":"a"}}\n{"error":"boom"}').error, "boom");
});

test("a browser ref copied with its label is understood; anything else stays as the model wrote it", async () => {
  const ref = (v, name = "browser_click") => plainRefs({ name, input: { ref: v } }).input.ref;
  for (const v of ["0-30", "[0-30]", "[0-30] tab Service Request", "[0-30]tab Service Request", " 0-30 tab", "ref=0-30", "[ 0-30 ]"]) assert.equal(ref(v), "0-30", v);
  for (const v of ["tab Service Request", "31-12-2026", "0-30-1", "", "SR 0-30", 30, null]) assert.equal(ref(v), v);
  assert.equal(ref("[0-30] x", "crm_update"), "[0-30] x");
  assert.deepEqual(plainRefs({ name: "browser_fill_fields", input: { fields: [{ ref: "[1-2] text KM", text: "[1-2] a" }] } }).input.fields, [{ ref: "1-2", text: "[1-2] a" }]);
  const o = await ollama((_b, res) => { res.writeHead(200); end(res, { message: { content: "", tool_calls: [{ function: { name: "browser_click", arguments: { ref: "[0-30] tab Service Request" } } }] } }); });
  assert.equal((await o.turn()).toolCalls[0].input.ref, "0-30"); o.close();
});

test("a browser element is used only when it is on the newest page the model read", async () => {
  const clicked = [];
  const { t, seen } = await run(local(), (n) => [
    ans(call("browser_open")), ans(call("browser_click", { ref: "0-12" })), // nothing read yet
    ans(call("browser_snapshot")), ans(call("browser_click", { ref: "0-12" })), ans(call("browser_click", { ref: "0-2" })), // not there; there
    ans(call("browser_click", { ref: "0-2" })), // the click may have opened another page
    ans(call("browser_snapshot")), ans(call("browser_type", { ref: "0-1", text: "a" })), ans(call("browser_type", { ref: "0-2", text: "b" })), // typing keeps the page
    ans(call("browser_fill_fields", { fields: [{ ref: "0-1", text: "a" }, { ref: "0-77", text: "b" }] })), done("RESULT: HOLD"),
  ][n - 1], { tools: { browser_open: async () => ({ content: "Now at" }), browser_snapshot: async () => ({ content: page(1) }), browser_click: async (i) => { clicked.push(i.ref); return { content: "Now at" }; },
    browser_type: async (i) => { clicked.push(i.ref); return { content: "ok" }; }, browser_fill_fields: async () => { clicked.push("fields"); return { content: "ok" }; } } });
  assert.equal(t.status, "completed", t.error);
  assert.deepEqual(clicked, ["0-2", "0-1", "0-2"]);
  const said = seen.at(-1).transcript.flatMap((e) => (e.role === "tool" ? e.results : [])).filter((r) => r.is_error).map((r) => r.content);
  assert.equal(said.length, 4); assert.match(said[0], /not read it yet/); assert.match(said[1], /no element 0-12/); assert.match(said[3], /no element 0-77/);
});

test("a RESULT with a made-up record number is refused; the employee goes on, or the task fails", async () => {
  const tools = { browser_snapshot: async () => ({ content: 'SR-MbtPlt/JP2-2627-011623 | Open\n[0-1] link "JC-MbtPlt-JP2-2627-010961"' }) };
  const ok = "RESULT: OPENED\nREG: RJ45CR5863\nSR: SR-MbtPlt/JP2-2627-011623\nJC: JC-MbtPlt-JP2-2627-010961\nREASON:";
  const lie = ok.replace("010961", "011623");
  let r = await run(local(), (n) => [ans(call("browser_snapshot")), done(lie), ans(call("browser_snapshot", { again: 1 })), done(ok)][n - 1], { tools });
  assert.equal(r.t.status, "completed", r.t.error); assert.equal(r.t.output, ok); assert.equal(r.acts("answer.refused").length, 1);
  assert.match(r.seen.at(-1).transcript.findLast((e) => e.role === "user").text, /refused: JC-MbtPlt-JP2-2627-011623/);
  r = await run(local(), (n) => (n === 1 ? ans(call("browser_snapshot")) : done(lie)), { tools });
  assert.equal(r.t.status, "failed"); assert.match(r.t.error, /JC-MbtPlt-JP2-2627-011623/); assert.equal(r.seen.length, 4);
  // A part of a real number is not a real number; the task's own numbers and plain answers are fine.
  const tr = [{ role: "user", text: "Find SR-MbtPlt/JP2-2627-011623" }, { role: "user", text: "[AI OS runner] JC-X-9999" }];
  assert.deepEqual(madeUpNumbers(tr, "RESULT: OPENED\nSR: SR-MbtPlt/JP2-2627-011623\nREASON: JC-X-9999 SR-MbtPlt/JP2-2627-0116"), ["JC-X-9999", "SR-MbtPlt/JP2-2627-0116"]);
  assert.deepEqual(madeUpNumbers(tr, "RESULT: HOLD\nJC:\nREASON: could not find JC-X-9999"), []);
  assert.deepEqual(madeUpNumbers(tr, "RESULT: HOLD\nJC: JC-X-9999\nREASON:"), ["JC-X-9999"]);
  assert.deepEqual(madeUpNumbers(tr, "I read about JC-Z-12345."), []);
});

test("an unreadable tool call is asked again without doing anything; the task fails only when it goes on", async () => {
  const o = await ollama((_b, res) => { res.writeHead(500); res.end(JSON.stringify({ error: "error parsing tool call: raw='{\"ref\"}', err=invalid character '}' after object key" })); });
  await assert.rejects(o.turn(), (e) => e.code === "bad_call" && e.kind === "model"); assert.equal(o.got.length, 1); o.close();
  const bad = () => { throw new InferenceError("bad_call", "S"); };
  let r = await run(local(), (n) => (n === 1 ? ans(call("look")) : n <= 6 ? bad() : done("ok")), { tools: { look: async () => ({ content: "ok" }) } });
  assert.equal(r.t.status, "completed", r.t.error); assert.match(JSON.stringify(r.seen.at(-1).transcript), /not valid JSON/);
  r = await run(local(), bad); assert.equal(r.t.status, "failed"); assert.match(r.t.error, /cannot be read/); assert.equal(r.seen.length, 6);
});

test("a thinking model gets its own earlier thinking back during the task; other models get nothing new", async () => {
  const caps = { server_info: { models: { m: { chat: true, tools: true, thinking: true, context: 40960 } } } };
  const reply = (_b, res) => { res.writeHead(200); line(res, { message: { thinking: "first ACR, " }, done: false }); end(res, { message: { content: "", thinking: "then save", tool_calls: [{ function: { name: "look", arguments: {} } }] } }); };
  const o = await ollama(reply);
  const a = await o.turn({ thinking: true }, caps); assert.equal(a.raw.ollama_thinking, "first ACR, then save");
  await o.turn({ thinking: true, transcript: [{ role: "user", text: "go" }, { role: "assistant", text: "", tool_calls: a.toolCalls, raw: a.raw }, { role: "tool", results: [{ id: "1", name: "look", content: "x" }] }] }, caps);
  assert.equal(o.got.at(-1).body.messages[2].thinking, "first ACR, then save");
  assert.equal((await o.turn({}, caps)).raw, undefined); o.close();
  const t = [{ role: "assistant", text: "", tool_calls: [], raw: a.raw }, { role: "tool", results: [] }, { role: "assistant", text: "", tool_calls: [], raw: a.raw }];
  assert.deepEqual(modelView(t, { before: 2, level: 1 }).map((e) => !!e.raw), [false, false, true]);
});

test("a RESULT written in bold or as a list is read as what it says; other texts stay as they are", async () => {
  const plain = "All done.\n\nRESULT: OPENED\nSR: SR-MbtPlt/JP2-2627-1\nJC:\nSIGNED_OUT: yes\nREASON: saved, 2 * 3";
  assert.equal(plainResult("All done.\n\n**RESULT:** OPENED\n- **SR**: `SR-MbtPlt/JP2-2627-1`\n**JC:**\n**SIGNED_OUT: yes**\n* REASON: saved, 2 * 3"), plain);
  assert.equal(plainResult(plain), plain);
  const other = "**NOTE:** 3 cars\n- **SR**: none"; assert.equal(plainResult(other), other);
  const r = await run(local(), () => done("**RESULT:** HOLD\n**REASON:** x")); assert.equal(r.t.output, "RESULT: HOLD\nREASON: x");
});

test("a job card counts only when it was read as the one of the reported service request", async () => {
  // As on 2 Jan 2027: the page is at the first row (an old visit); today's row has no job card yet.
  const list = (at, jc) => `URL: u\nTitle: Service Request Field Service Details: ${at}\nText:\nSR-MbtPlt/JP1-2425-008581 Accident Closed Workshop SR-MbtPlt/JP1-2627-013175 Accident Open Customer Complaints 1 - 1 of 1 Job Card 1 - 1 of 1 New Job Card ${jc}`;
  const old = list("SR-MbtPlt/JP1-2425-008581", "JC-MbtPlt-JP1-2425-007661");
  const say = (jc) => `RESULT: EXISTS\nREG: RJ60CB4821\nSR: SR-MbtPlt/JP1-2627-013175\nJC: ${jc}\nREASON:`;
  const wrong = say("JC-MbtPlt-JP1-2425-007661"); const right = say("JC-MbtPlt-JP1-2627-012345");
  const tr = (...pages) => pages.map((content) => ({ role: "tool", results: [{ content }] }));
  assert.equal(foreignJobCard(tr(old), wrong).owner, "SR-MbtPlt/JP1-2425-008581");
  const own = list("SR-MbtPlt/JP1-2627-013175", "JC-MbtPlt-JP1-2627-012345");
  assert.equal(foreignJobCard(tr(old, own), right), null); assert.ok(foreignJobCard(tr(old, own), wrong));
  // EV: the list has a job card column, so the row itself is proof. A page without an SR in its title proves nothing either way.
  const row = "Title: Service Request Field Service Details: SR-MbtPlt/JP1-2425-008581\nSR-MbtPlt/JP1-2627-013175 Accident Open JC-MbtPlt-JP1-2627-012345 SR-MbtPlt/JP1-2526-000001";
  assert.equal(foreignJobCard(tr(row), right), null); assert.equal(foreignJobCard(tr("JC-MbtPlt-JP1-2425-007661"), wrong), null);
  assert.equal(foreignJobCard(tr(old), "RESULT: HOLD\nSR: SR-MbtPlt/JP1-2627-013175\nJC: JC-MbtPlt-JP1-2425-007661"), null);
  let page = old; const tools = { browser_snapshot: async () => ({ content: page }) };
  let r = await run(local(), (n) => { if (n === 3) page = own; return [ans(call("browser_snapshot")), done(wrong), ans(call("browser_snapshot", { again: 1 })), done(right)][n - 1]; }, { tools });
  assert.equal(r.t.status, "completed", r.t.error); assert.equal(r.t.output, right); assert.equal(r.acts("answer.refused").length, 1);
  page = old; r = await run(local(), (n) => (n === 1 ? ans(call("browser_snapshot")) : done(wrong)), { tools });
  assert.equal(r.t.status, "failed"); assert.match(r.t.error, /job card of another service request/);
});
