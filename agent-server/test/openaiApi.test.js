// "OpenAI API" provider: its own API-key accounts on the serverless runner,
// reusing the OpenAI adapter and sealed credentials, apart from Codex.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RUNTIMES, methodsFor, runtimeForProvider, credentialProblem } from "../../src/lib/aiOs/providerCatalog.js";
import { PROVIDERS } from "../../src/lib/aiOs/constants.js";
import { seal } from "../../src/lib/aiOs/seal.js";
import { createEdgeAccounts } from "../src/runtimes/accounts.js";
import { tickEdgeOps, cheapestPriced } from "../src/runtimes/edgeOps.js";
import { createOpenAIAdapter, textModels } from "../src/adapters/openai.js";
import { priceUsage, maxRate } from "../src/pricing.js";
import { selectExecutor } from "../src/harness.js";
import { createMemoryStore } from "./memoryStore.js";

const HOST = "supabase-edge";

function fakeOpenAI() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null });
    if (init.headers.authorization !== "Bearer sk-test-key-aaaaaaaaaaaaaaaaaaaa") return new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
    if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "gpt-6-luna" }, { id: "gpt-6.1-terra" }, { id: "text-embedding-3-large" }, { id: "gpt-realtime" }, { id: "tts-1" }] }));
    return new Response(JSON.stringify({ model: JSON.parse(init.body).model, choices: [{ finish_reason: "stop", message: { content: "OK" } }], usage: { prompt_tokens: 20, completion_tokens: 2 } }));
  };
  return { calls, fetchImpl };
}

async function setup({ budget = null } = {}) {
  const store = createMemoryStore({ accounts: [], ops: [], hosts: [], usage: [] });
  const api = fakeOpenAI();
  const edge = createEdgeAccounts({ store, hostId: HOST, makeAdapter: { openai_api: (k) => createOpenAIAdapter({ apiKey: k, fetchImpl: api.fetchImpl }) } });
  const k = await edge.publish();
  const sealed = await seal(k.publicKey, { method: "api_key", credential: "sk-test-key-aaaaaaaaaaaaaaaaaaaa" }, { hostId: HOST, accountId: "acc-1" });
  store._s.accounts.push({ id: "acc-1", runtime: "openai_api", label: "OpenAI credits", host_id: HOST, auth_method: "api_key", status: "pending",
    sealed_credential: sealed, credential_revision: 1, is_default: true, monthly_budget_usd: budget });
  return { store, edge, api };
}

test("catalogue: OpenAI API is its own provider, API keys on the serverless runner only; Codex unchanged", () => {
  assert.equal(RUNTIMES.openai_api.label, "OpenAI API");
  assert.equal(runtimeForProvider("OpenAI API"), "openai_api");
  assert.equal(runtimeForProvider("Codex"), "codex");
  assert.deepEqual(methodsFor("openai_api", "edge"), ["api_key"]);
  assert.deepEqual(methodsFor("openai_api", "agent_host"), []);
  assert.deepEqual(methodsFor("codex", "edge"), ["api_key"]);
  assert.ok(methodsFor("codex", "agent_host").includes("browser"));
  assert.equal(credentialProblem("openai_api", "api_key", "sk-proj-abcdefghijklmnopqrstuvwxyz"), null);
  assert.equal(PROVIDERS["OpenAI API"].adapter, "openai_api");
});

test("an OpenAI API agent uses the openai_api adapter (the same OpenAI engine as Codex keys)", () => {
  const deps = { adapters: { openai: { name: "codex" }, openai_api: { name: "openai_api" } } };
  assert.equal(selectExecutor({ provider: "OpenAI API", execution_environment: "techwheels_runner" }, deps, {}).adapter.name, "openai_api");
  assert.equal(selectExecutor({ provider: "Codex", execution_environment: "techwheels_runner" }, deps, {}).adapter.name, "codex");
});

test("textModels keeps chat models and drops audio, embedding and speech models", () => {
  assert.deepEqual(textModels(["gpt-6-luna", "text-embedding-3-large", "gpt-realtime", "tts-1", "o3", "gpt-6-luna", "gpt-image-2"]), ["gpt-6-luna", "o3"]);
});

test("apply: the key is accepted by listing models (no tokens spent) and the list is kept on the account", async () => {
  const { store, edge, api } = await setup();
  store._s.ops.push({ id: "op1", account_id: "acc-1", host_id: HOST, kind: "apply", status: "pending" });
  await tickEdgeOps({ store, edge, hostId: HOST, settings: {} });
  const a = store._s.accounts[0];
  assert.equal(a.status, "signed_in");
  assert.deepEqual(a.models, ["gpt-6-luna", "gpt-6.1-terra"]);
  assert.equal(api.calls.length, 1);
  assert.ok(api.calls[0].url.endsWith("/models"));
  assert.equal(store._s.usage.length, 0);
  assert.equal(store._s.ops[0].status, "succeeded");
});

test("test: one tiny request on the cheapest priced model, charged to that account", async () => {
  const { store, edge, api } = await setup();
  store._s.ops.push({ id: "op1", account_id: "acc-1", host_id: HOST, kind: "test", status: "pending" });
  await tickEdgeOps({ store, edge, hostId: HOST, settings: {} });
  assert.equal(api.calls[1].body.model, "gpt-6-luna");
  assert.equal(store._s.usage.length, 1);
  assert.equal(store._s.usage[0].provider_account_id, "acc-1");
  assert.equal(cheapestPriced(["gpt-6.1-terra", "gpt-6-luna", "unknown-x"]), "gpt-6-luna");
});

test("agent turns go through the agent's own account; usage names the account; budget stops further calls", async () => {
  const { store, edge } = await setup({ budget: 1 });
  store._s.accounts[0].status = "signed_in";
  const agent = { provider: "OpenAI API", provider_account_id: "acc-1" };
  const { adapter, account } = await edge.resolve(agent, "openai_api");
  assert.equal(account.id, "acc-1");
  const res = await adapter.complete({ model: "gpt-6-luna", system: "s", transcript: [{ role: "user", text: "hi" }], tools: [] });
  assert.equal(res.text, "OK");
  // A Codex agent cannot borrow an OpenAI API account.
  await assert.rejects(edge.resolve({ provider: "Codex", provider_account_id: "acc-1" }, "openai"), /OpenAI API/);
  store._s.usage.push({ provider_account_id: "acc-1", cost_usd: 1.2 });
  await assert.rejects(edge.resolve(agent, "openai_api"), /Monthly budget of \$1 .*reached/);
});

test("pricing: official OpenAI rates; pro models priced but not used for unknown models", () => {
  const p = priceUsage("gpt-6-luna", "gpt-6-luna", { input_tokens: 1_000_000, output_tokens: 1_000_000 });
  assert.deepEqual([p.priced, p.cost], [true, 0.6]);
  assert.equal(priceUsage("gpt-5.5-pro", null, { output_tokens: 1_000_000 }).cost, 180);
  assert.ok(maxRate().output < 180);
});
