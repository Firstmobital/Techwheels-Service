import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore, makeAgent } from "./memoryStore.js";
import { runTask } from "../src/harness.js";
import { createEdgeAccounts, edgeHostKey } from "../src/runtimes/accounts.js";
import { createInferenceHost, HOST_ID, PROVIDER } from "../src/runtimes/inference.js";
import { answerProblem, createGatewayClient, estimateTokens, InferenceError, schemaProblem } from "../src/adapters/selfHosted.js";
import { seal } from "../../src/lib/aiOs/seal.js";
import { validateAgentSecurity } from "../../src/lib/aiOs/constants.js";
import { createServer } from "../src/index.js";

const SRV = "22222222-2222-4222-8222-000000000001";
const CLOUD = "22222222-2222-4222-8222-0000000000c1";
const MODELS = {
  "qwen3:4b-instruct": { capabilities: ["completion", "tools"], size: 2.6e9 },
  "qwen3:8b": { capabilities: ["completion", "tools", "thinking"], size: 5.2e9 },
  "qwen3-vl:4b": { capabilities: ["completion", "tools", "vision", "thinking"], size: 3.3e9 },
};
const TOOL = { name: "stock_count", description: "Cars in stock", input_schema: { type: "object", properties: { model: { type: "string" } }, required: ["model"] } };

// Ollama's API behind the gateway client's interface.
function fakeOllama(answers = [], { down = null } = {}) {
  const f = { calls: [], down, answers: [...answers], models: structuredClone(MODELS),
    async request(server, method, path, { body, apiKey } = {}) {
      f.calls.push({ server: server.endpoint_url, method, path, body, apiKey });
      if (f.down) throw new InferenceError(f.down, server.label);
      const ok = (json, headers = {}) => ({ status: 200, json, headers });
      if (path === "/api/version") return ok({ version: "0.40.26" });
      if (path === "/api/tags") return ok({ models: [...Object.entries(f.models).map(([name, m]) => ({ name, size: m.size, details: {} })), { name: "gpt-oss:120b-cloud", remote_host: "https://ollama.com" }] });
      if (path === "/api/show") return ok({ capabilities: f.models[body.model].capabilities, model_info: { "qwen3.context_length": 40960 } });
      if (path === "/api/chat") {
        const a = f.answers.length > 1 ? f.answers.shift() : f.answers[0] || { content: "OK" };
        if (a.status) return { status: a.status, json: { error: a.error }, headers: {} };
        return ok({ model: body.model, message: { role: "assistant", content: a.content || "", ...(a.thinking ? { thinking: a.thinking } : {}), ...(a.tool_calls ? { tool_calls: a.tool_calls } : {}) }, done_reason: a.done_reason || "stop",
          prompt_eval_count: 300, eval_count: 40, eval_duration: 1e9, load_duration: 2e9, prompt_eval_duration: 5e8, total_duration: 3.5e9 }, { "x-tw-queue-ms": "120", "x-tw-duration-ms": "3600" });
      }
      throw new Error(`unexpected ${path}`);
    } };
  return f;
}
const chats = (f) => f.calls.filter((c) => c.path === "/api/chat").map((c) => c.body);

async function setup(client, { agent = {}, account = {}, accounts = [], agentFiles, cloudAnswer } = {}) {
  const a = makeAgent({ provider: PROVIDER, execution_environment: "self_hosted", model: "qwen3:8b", provider_account_id: SRV, tools: [], ...agent });
  const store = createMemoryStore({ agents: [a], agentFiles, accounts: [{ id: SRV, runtime: "self_hosted", label: "Techwheels Local AI Server 01", host_id: HOST_ID, auth_method: "none", status: "pending", is_default: true,
    endpoint_url: "http://10.77.0.2:11434", server_kind: "ollama", max_concurrency: 1, request_timeout_seconds: 300, max_retries: 1, context_tokens: 8192, server_info: {}, credential_revision: 0, ...account }, ...accounts] });
  const cloud = { calls: [], async complete(req) { cloud.calls.push(req); return cloudAnswer || { text: "from the cloud", toolCalls: [], stop: "end", model: req.model, usage: { input_tokens: 10, output_tokens: 5 } }; } };
  const edge = createEdgeAccounts({ store, hostId: "supabase-edge", makeAdapter: { openai_api: () => cloud } });
  const host = createInferenceHost({ cfg: { env: {} }, store, edge, client, runOptions: { sleep: async () => {} } });
  await host.checkAll();
  const deps = { store, cfg: { env: {}, cancelPollMs: 0 }, adapters: { self_hosted: host.adapter }, engine: () => null, buildTools: async () => (a.tools.length ? [{ ...TOOL, execute: async ({ model }) => ({ content: `${model}: 7 cars` }) }] : []) };
  const run = async (task = {}) => {
    if (!task.again) await store.insertTask({ title: "Test", instruction: "How many Nexon are in stock?", kind: "task", agent_id: a.id, max_attempts: 2, created_at: new Date().toISOString(), ...task });
    const [t] = await store.claimTasks("oracle", ["self_hosted"], 1);
    if (!t) return null;
    await runTask(t, deps);
    return store.getTask(t.id);
  };
  return { store, a, cloud, edge, host, run, server: () => store._s.accounts[0] };
}

test("discovery lists installed models with their abilities, and never cloud models", async () => {
  const f = fakeOllama();
  const { server } = await setup(f);
  assert.equal(server().status, "signed_in");
  assert.deepEqual(server().models, ["qwen3-vl:4b", "qwen3:4b-instruct", "qwen3:8b"]);
  assert.equal(server().server_info.models["qwen3-vl:4b"].vision, true);
  assert.equal(server().server_info.models["qwen3:4b-instruct"].vision, false);
  assert.match(server().identity, /0\.40\.26; 3 models/);
});

test("an authorised tool call runs, and the answer costs nothing", async () => {
  const f = fakeOllama([{ tool_calls: [{ function: { name: "stock_count", arguments: { model: "Nexon" } } }] }, { content: "There are 7 Nexon cars." }]);
  const { store, run } = await setup(f, { agent: { tools: ["crm"] } });
  const t = await run();
  assert.equal(t.status, "completed", t.error);
  assert.equal(t.output, "There are 7 Nexon cars.");
  const [first, second] = chats(f);
  assert.equal(first.think, false);
  assert.equal(first.options.num_ctx, 8192);
  assert.equal(first.truncate, false);
  assert.deepEqual(second.messages.at(-1), { role: "tool", tool_name: "stock_count", tool_call_id: second.messages.at(-2).tool_calls[0].id, content: "Nexon: 7 cars" });
  assert.equal(store._s.usage.length, 2);
  for (const u of store._s.usage) {
    assert.equal(u.cost_usd, 0);
    assert.equal(u.provider_account_id, SRV);
    assert.deepEqual([u.queue_ms, u.duration_ms, u.load_ms, u.first_token_ms, u.tokens_per_second], [120, 3600, 2000, 2500, 40]);
  }
  assert.ok(!store._s.activity.some((x) => x.action === "usage.unpriced"));
});

test("a tool the employee does not have is refused, not run", async () => {
  const f = fakeOllama([{ tool_calls: [{ function: { name: "delete_everything", arguments: {} } }] }, { content: "I cannot do that." }]);
  const { run } = await setup(f, { agent: { tools: ["crm"] } });
  assert.equal((await run()).status, "completed");
  assert.match(chats(f)[1].messages.at(-1).content, /Unknown tool/);
});

const SCHEMA = { type: "object", required: ["count", "model"], additionalProperties: false, properties: { count: { type: "integer", minimum: 0 }, model: { type: "string" } } };

test("structured answers are checked, asked again once, then refused", async () => {
  const good = '{"count":7,"model":"Nexon"}';
  let f = fakeOllama([{ content: good }]);
  let s = await setup(f, { agent: { engine_config: { response_schema: SCHEMA } } });
  assert.equal((await s.run()).output, good);
  assert.deepEqual(chats(f)[0].format, SCHEMA);

  // With tools the format waits for the final answer.
  f = fakeOllama([{ tool_calls: [{ function: { name: "stock_count", arguments: { model: "Nexon" } } }] }, { content: "Seven cars" }, { content: good }]);
  s = await setup(f, { agent: { tools: ["crm"], engine_config: { response_schema: SCHEMA } } });
  assert.equal((await s.run()).output, good);
  assert.deepEqual(chats(f).map((b) => [!!b.format, !!b.tools]), [[false, true], [false, true], [true, false]]);

  f = fakeOllama([{ content: '{"count":"many"}' }]);
  s = await setup(f, { agent: { engine_config: { response_schema: SCHEMA } } });
  const t = await s.run();
  assert.equal(t.status, "failed");
  assert.match(t.error, /required format/);
});

test("a model that only thinks is reported clearly, and JSON is announced in the prompt", async () => {
  let f = fakeOllama([{ content: "", thinking: "hmm ...", done_reason: "length" }]);
  let s = await setup(f);
  const t = await s.run();
  assert.equal(t.status, "failed");
  assert.match(t.error, /filled its whole context of 40960 tokens with thinking/);
  assert.deepEqual(chats(f).map((c) => c.options.num_ctx), [8192, 16384, 32768, 40960], "more room first, as far as the model goes");
  f = fakeOllama([{ content: '{"count":7,"model":"Nexon"}' }]);
  s = await setup(f, { agent: { engine_config: { response_schema: SCHEMA } } });
  await s.run();
  assert.match(chats(f)[0].messages[0].content, /only JSON/);
});

test("schema checks", () => {
  assert.equal(answerProblem(SCHEMA, '{"count":1,"model":"x"}'), null);
  assert.match(answerProblem(SCHEMA, "hello"), /not JSON/);
  assert.match(schemaProblem(SCHEMA, { count: 1 }), /model is missing/);
  assert.match(schemaProblem(SCHEMA, { count: -1, model: "x" }), /out of range/);
  assert.match(schemaProblem(SCHEMA, { count: 1, model: "x", extra: 1 }), /not expected/);
  assert.match(schemaProblem({ type: "array", items: { enum: ["a"] } }, ["b"]), /\[0\] must be one of a/);
});

test("thinking-capable models get think:false and no answer limit when thinking is off", async () => {
  const f = fakeOllama([{ tool_calls: [{ function: { name: "stock_count", arguments: { model: "X" } } }] }, { content: "7 cars" }]);
  const { run } = await setup(f, { agent: { model: "qwen3-vl:4b", tools: ["crm"], engine_config: { thinking: false } } });
  await run();
  const [first] = chats(f);
  assert.equal(first.think, false);
  assert.equal(first.options.num_predict, -1);
});

test("pictures go to vision models only, and are not saved in the task", async () => {
  const files = (id) => ({ [id]: { "car.jpg": { mime: "image/jpeg", data: "aGVsbG8=" } } });
  const agent = { id: "agent-v", model: "qwen3-vl:4b" };
  let f = fakeOllama([{ content: "A blue car" }]);
  let s = await setup(f, { agent, agentFiles: files("agent-v") });
  assert.equal((await s.run({ input: { image_files: ["car.jpg"] } })).output, "A blue car");
  assert.deepEqual(chats(f)[0].messages[1].images, ["aGVsbG8="]);
  assert.ok(!JSON.stringify(s.store._s.tasks).includes("aGVsbG8="));
  f = fakeOllama();
  s = await setup(f, { agent: { ...agent, model: "qwen3:8b" }, agentFiles: files("agent-v") });
  assert.match((await s.run({ input: { image_files: ["car.jpg"] } })).error, /cannot read pictures/);
});

test("clear refusals: missing model, no tool support, prompt too long", async () => {
  let s = await setup(fakeOllama(), { agent: { model: "llama9:70b" } });
  assert.match((await s.run()).error, /not installed on "Techwheels Local AI Server 01"/);
  const f = fakeOllama(); f.models["qwen3:8b"].capabilities = ["completion"];
  s = await setup(f, { agent: { tools: ["crm"] } });
  assert.match((await s.run()).error, /cannot use tools/);
  s = await setup(fakeOllama());
  assert.equal((await s.run({ instruction: "x".repeat(40_000) })).status, "completed", "the server's old 8,192 setting is no limit");
  s = await setup(fakeOllama());
  assert.match((await s.run({ instruction: "x".repeat(400_000) })).error, /needs about \d+ tokens and qwen3:8b can hold 40960/);
  assert.ok(estimateTokens([{ role: "user", content: "स्टॉक में कितनी गाड़ियाँ हैं" }]) > estimateTokens([{ role: "user", content: "a".repeat(29) }]));
});

test("local only: an offline server makes the task wait, use no cloud, and finish later", async () => {
  const f = fakeOllama([{ content: "Done" }]);
  // A fallback account is present, but the policy is local only.
  const s = await setup(f, { agent: { engine_config: { execution_policy: "local_only", fallback_account_id: CLOUD, fallback_model: "gpt-6-luna" } } });
  f.down = "server_offline";
  let t = await s.run();
  assert.equal(t.status, "queued");
  assert.equal(t.attempts, 0, "waiting does not use up an attempt");
  assert.ok(new Date(t.not_before) > new Date());
  assert.equal(chats(f).length, 2, "tried once more before waiting");
  assert.equal(s.cloud.calls.length, 0);
  assert.equal(s.store._s.usage.length, 0);
  f.down = null; t.not_before = null;
  t = await s.run({ again: true });
  assert.equal(t.status, "completed");
  assert.equal(s.cloud.calls.length, 0);
});

test("losing the PC in the middle keeps the progress and never repeats a tool", async () => {
  const f = fakeOllama([{ tool_calls: [{ function: { name: "stock_count", arguments: { model: "Nexon" } } }] }, { content: "7 cars" }]);
  const s = await setup(f, { agent: { tools: ["crm"] } });
  const real = f.request; let n = 0;
  f.request = async (...a) => { if (a[2] === "/api/chat" && ++n >= 2 && n <= 3) throw new InferenceError("server_lost", "x"); return real(...a); };
  let t = await s.run();
  assert.equal(t.status, "queued");
  t.not_before = null;
  t = await s.run({ again: true });
  assert.equal(t.output, "7 cars");
  assert.equal(s.store._s.activity.filter((x) => x.action === "tool.called").length, 1);
});

test("waiting has an end only when the employee has one, counted from when the server went away", async () => {
  const f = fakeOllama();
  const s = await setup(f, { agent: { engine_config: { max_wait_hours: 1 } } });
  f.down = "server_offline";
  let t = await s.run({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
  assert.equal(t.status, "queued", "an old task is not a reason: the server has only just gone");
  t.state.waiting_since = Date.now() - 2 * 3600_000; t.not_before = null;
  t = await s.run({ again: true });
  assert.equal(t.status, "failed");
  assert.match(t.error, /is offline/);
});

const cloudAccount = async () => {
  const key = createMemoryStore({}); const h = await edgeHostKey(key);
  return { edgeKey: key._s.edgeKey, account: { id: CLOUD, runtime: "openai_api", label: "Cloud", host_id: "supabase-edge", auth_method: "api_key", status: "signed_in", credential_revision: 1, is_default: true,
    sealed_credential: await seal(h.publicKey, { method: "api_key", credential: "sk-test-key-for-unit-tests" }, { hostId: "supabase-edge", accountId: CLOUD }) } };
};
const FALLBACK = { execution_policy: "cloud_fallback", fallback_account_id: CLOUD, fallback_model: "gpt-6-luna" };

test("cloud fallback: only when chosen, only before work has started, and logged", async () => {
  const c = await cloudAccount();
  const f = fakeOllama([{ content: "local" }]);
  const s = await setup(f, { agent: { engine_config: FALLBACK }, accounts: [c.account] });
  s.store._s.edgeKey = c.edgeKey;
  assert.equal((await s.run()).output, "local");
  assert.equal(s.cloud.calls.length, 0, "the local server is preferred");
  f.down = "server_offline";
  const t = await s.run();
  assert.equal(t.output, "from the cloud");
  assert.equal(s.cloud.calls[0].model, "gpt-6-luna");
  assert.ok(s.store._s.activity.some((x) => x.action === "inference.cloud_fallback"));
  assert.ok(s.store._s.usage.at(-1).cost_usd > 0, "cloud use is charged at its real price");
  assert.equal(s.store._s.usage.at(-1).provider_account_id, CLOUD);
});

test("cloud fallback never takes over a task that has begun", async () => {
  const c = await cloudAccount();
  const f = fakeOllama([{ tool_calls: [{ function: { name: "stock_count", arguments: { model: "Nexon" } } }] }]);
  const s = await setup(f, { agent: { tools: ["crm"], engine_config: FALLBACK }, accounts: [c.account] });
  s.store._s.edgeKey = c.edgeKey;
  const real = f.request; let n = 0;
  f.request = async (...a) => { if (a[2] === "/api/chat" && ++n >= 2) throw new InferenceError("server_offline", "x"); return real(...a); };
  assert.equal((await s.run()).status, "queued");
  assert.equal(s.cloud.calls.length, 0);
});

test("a gateway that ends the same answer three times is reported as what it is", async () => {
  const f = fakeOllama();
  const s = await setup(f);
  f.down = "server_timeout";
  assert.match((await s.run()).error, /did not finish in time/);
  assert.equal(chats(f).length, 3);
  assert.deepEqual(s.store._s.activity.filter((x) => x.action === "inference.interrupted").map((x) => x.detail.kind), ["gateway_limit", "gateway_limit", "gateway_limit"]);
});

test("check, test and switch off from AI Providers", async () => {
  const f = fakeOllama([{ content: "OK" }]);
  const s = await setup(f);
  const op = async (kind) => { const o = { id: `op-${kind}-${s.store._s.ops.length}`, account_id: SRV, host_id: HOST_ID, kind, status: "pending" }; s.store._s.ops.push(o); await s.host.tick(); return s.store.getOp(o.id); };
  assert.equal((await op("check")).status, "succeeded");
  const t = await op("test");
  assert.equal(t.status, "succeeded");
  assert.match(t.message, /qwen3:4b-instruct answered in 3\.6s at 40 tokens\/s, 2\.0s of it loading/);
  assert.equal(s.server().last_test_ok, true);
  f.down = "server_offline";
  const off = await op("check");
  assert.equal(off.status, "failed");
  assert.equal(s.server().status, "failed");
  assert.ok(s.store._s.activity.some((x) => x.action === "inference.offline"));
  await s.host.checkAll();
  assert.equal(s.store._s.activity.filter((x) => x.action === "inference.offline").length, 1, "logged once, not every minute");
  f.down = null; await s.host.checkAll();
  assert.ok(s.store._s.activity.some((x) => x.action === "inference.online"));
  await op("logout");
  assert.equal(s.server().status, "signed_out");
  assert.match((await s.run()).error, /switched off/);
  const before = f.calls.length; await s.host.checkAll();
  assert.equal(f.calls.length, before, "a switched-off server is left alone");
});

test("a server key is sealed, opened only here, and sent only with its own server", async () => {
  const store = createMemoryStore({}); const h = await edgeHostKey(store);
  const sealed = await seal(h.publicKey, { method: "api_key", credential: "vllm-key" }, { hostId: HOST_ID, accountId: SRV });
  const f = fakeOllama([{ content: "hi" }]);
  const s = await setup(f, { account: { auth_method: "api_key", sealed_credential: sealed, credential_revision: 1 } });
  s.store._s.edgeKey = store._s.edgeKey; f.calls.length = 0;
  // A fresh host, as after a restart, reads the key from the vault.
  const edge = createEdgeAccounts({ store: s.store, hostId: "supabase-edge", makeAdapter: {} });
  const host = createInferenceHost({ cfg: { env: {} }, store: s.store, edge, client: f });
  await host.checkAll();
  assert.ok(f.calls.length && f.calls.every((c) => c.apiKey === "vllm-key"));
  assert.ok(!JSON.stringify(s.store._s.activity).includes("vllm-key"));
});

test("vLLM and compatible servers use the existing OpenAI adapter", async () => {
  const seen = [];
  const client = { async request(server, method, path, { body } = {}) {
    if (path === "/v1/models") return { status: 200, json: { data: [{ id: "Qwen/Qwen4-35B", max_model_len: 32768 }] }, headers: {} };
    seen.push({ path, body: JSON.parse(body) });
    return { status: 200, headers: { "x-tw-duration-ms": "2000", "x-tw-queue-ms": "0" }, json: { model: "Qwen/Qwen4-35B", choices: [{ finish_reason: "stop", message: { content: "hello" } }], usage: { prompt_tokens: 20, completion_tokens: 100 } } };
  } };
  const s = await setup(client, { agent: { model: "Qwen/Qwen4-35B" }, account: { server_kind: "vllm", endpoint_url: "http://10.77.0.3:8000" } });
  const t = await s.run();
  assert.equal(t.output, "hello", t.error);
  assert.equal(seen[0].path, "/v1/chat/completions");
  assert.equal(s.store._s.usage[0].cost_usd, 0);
  assert.equal(s.store._s.usage[0].tokens_per_second, 50);
});

test("the gateway client talks only to the private gateway address", () => {
  assert.throws(() => createGatewayClient({ url: "https://example.com", token: "x" }), /http/);
});

test("the server joins the environment only when the gateway is set up", async () => {
  const cfg = () => ({ runnerId: "r", environments: ["switch"], concurrency: 1, pollMs: 1e6, heartbeatMs: 1e6, schedulerMs: 1e6, staleSeconds: 1e4, edgeHostId: "supabase-edge", wake: false, env: { AI_OS_QUEUE_WATCH: "0" } });
  const plain = createServer(cfg(), createMemoryStore({}));
  await plain.start(); await plain.stop();
  assert.equal(plain.deps.adapters.self_hosted, undefined);
  const c = cfg(); const store = createMemoryStore({});
  const srv = createServer(c, store, { inferenceClient: fakeOllama() });
  await srv.start(); await new Promise((r) => setTimeout(r, 50)); await srv.stop();
  assert.ok(srv.deps.adapters.self_hosted);
  assert.deepEqual(c.environments, ["switch", "self_hosted"]);
  assert.equal(store._s.hosts.find((h) => h.id === HOST_ID)?.kind, "inference");
});

test("settings checks for the employee form", () => {
  const base = { execution_environment: "self_hosted", provider: PROVIDER, monthly_budget_usd: 25, access: { operations: ["read"] } };
  assert.deepEqual(validateAgentSecurity({ ...base, engine_config: { execution_policy: "local_only" } }), []);
  assert.match(validateAgentSecurity({ ...base, engine_config: { execution_policy: "cloud_fallback" } }).join(), /needs an OpenAI API account/);
  assert.deepEqual(validateAgentSecurity({
    ...base, execution_environment: "agent_host",
    access: { ...base.access, browser: { allowed_hosts: ["dms.test"] } },
  }), []);
  assert.match(validateAgentSecurity({ ...base, provider: "Claude Code" }).join(), /AI OS agent host/);
  assert.match(validateAgentSecurity({ ...base, engine_config: { response_schema: [] } }).join(), /JSON Schema/);
});

test("an employee with long tasks can start at the context size it needs; never more than the model holds", async () => {
  for (const [start, want] of [[undefined, 8192], [32768, 32768], [999999, 40960]]) {
    const f = fakeOllama();
    const { run } = await setup(f, { agent: { engine_config: start ? { start_context: start } : {} }, account: { context_auto: true } });
    assert.equal((await run()).status, "completed"); assert.equal(chats(f).at(-1).options.num_ctx, want);
  }
});
