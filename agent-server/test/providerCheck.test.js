import test from "node:test";
import assert from "node:assert/strict";
import { checkDue, errorKind } from "../src/providerCheck.js";
import { ProviderError } from "../src/adapters/transcript.js";
import { createMemoryStore, makeAgent } from "./memoryStore.js";
import { createServer } from "../src/index.js";
import { generateHostKey, seal } from "../../src/lib/aiOs/seal.js";

const okAdapter = (calls) => ({ async complete(req) { calls.push(req); return { text: "OK", model: req.model, usage: { input_tokens: 10, output_tokens: 2 } }; } });
const failAdapter = (status) => ({ async complete() { throw new ProviderError(`error ${status}`, { status }); } });

test("error kinds are coarse and never carry provider text", () => {
  assert.equal(errorKind(new ProviderError("x", { status: 401 })), "auth");
  assert.equal(errorKind(new ProviderError("x", { status: 404 })), "model_not_found");
  assert.equal(errorKind(new ProviderError("x", { status: 429 })), "rate_limited");
  assert.equal(errorKind(Object.assign(new Error("t"), { name: "TimeoutError" })), "timeout");
  assert.equal(errorKind(new Error("fetch failed")), "network");
});

test("checks are due every 30 minutes when passing and 5 minutes when failing", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  assert.equal(checkDue(undefined, now), true);
  assert.equal(checkDue({ ok: true, at: new Date(now - 10 * 60_000).toISOString() }, now), false);
  assert.equal(checkDue({ ok: true, at: new Date(now - 31 * 60_000).toISOString() }, now), true);
  assert.equal(checkDue({ ok: false, at: new Date(now - 6 * 60_000).toISOString() }, now), true);
});

// API-key accounts belong to the serverless runner's host key; the browser
// seals each key to it. These tests seal exactly as the CRM page does.
async function edgeSetup({ accounts = [], agents = [makeAgent()], env = {} } = {}) {
  const store = createMemoryStore({ agents });
  const { privateKey, publicKey } = await generateHostKey();
  store._s.edgeKey = JSON.stringify(privateKey);
  for (const a of accounts) {
    const sealed = await seal(publicKey, { method: "api_key", credential: a.key }, { hostId: "supabase-edge", accountId: a.id });
    store._s.accounts.push({ host_id: "supabase-edge", auth_method: "api_key", credential_revision: 1, status: "signed_in", is_default: false, sealed_credential: sealed, ...a, key: undefined });
  }
  const cfg = { env, mode: "edge", runnerId: "edge", runnerKind: "techwheels_runner", environments: ["techwheels_runner"], concurrency: 1, staleSeconds: 120, minTurnMs: 1000, edgeHostId: "supabase-edge" };
  return { store, cfg, publicKey };
}
const GEM = "11111111-1111-4111-8111-111111111111";
const OAI = "22222222-2222-4222-8222-222222222222";

test("each API account is checked with its own key; failures record a coarse kind; usage is recorded", async () => {
  const keys = [];
  const { store, cfg } = await edgeSetup({ accounts: [
    { id: GEM, runtime: "gemini", label: "Gemini AI OS", key: "gem-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    { id: OAI, runtime: "codex", label: "OpenAI AI OS", key: "sk-openai-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
  ] });
  store._s.settings.default_model = { Gemini: "gemini-2.5-flash" };
  const calls = [];
  const makeAdapter = {
    gemini: (k) => { keys.push(k); return okAdapter(calls); },
    codex: (k) => { keys.push(k); return failAdapter(401); },
    claude_code: () => okAdapter([]),
  };
  const server = createServer(cfg, store, { makeAdapter });
  await server.runOnce({ budgetMs: 5000 });
  const gem = store._s.accounts.find((a) => a.id === GEM);
  const oai = store._s.accounts.find((a) => a.id === OAI);
  assert.deepEqual([gem.status, gem.last_test_ok], ["signed_in", true]);
  assert.equal(calls[0].model, "gemini-2.5-flash");
  assert.deepEqual([oai.status, oai.last_test_ok], ["expired", false]);
  assert.match(oai.last_test_detail, /refused the key/);
  assert.deepEqual(keys.sort(), ["gem-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "sk-openai-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]);
  assert.equal(store._s.usage.length, 1);
  const row = store._s.runners.find((r) => r.id === "edge");
  assert.equal(row.capabilities.provider_checks[GEM].ok, true);
  assert.ok(row.stats.last_run.at);
  // The serverless runner published its host row and public key (never the private part).
  const host = store._s.hosts.find((h) => h.id === "supabase-edge");
  assert.equal(host.kind, "edge");
  assert.equal(host.public_key.d, undefined);
  // A second, stateless instance reuses the stored result instead of re-checking.
  const server2 = createServer(cfg, store, { makeAdapter });
  await server2.runOnce({ budgetMs: 5000 });
  assert.equal(calls.length, 1);
});

test("the CRM's own AI keys are never used: an agent with no AI OS account fails with a clear message", async () => {
  const agent = makeAgent({ provider: "Claude Code" });
  const { store, cfg } = await edgeSetup({ agents: [agent], env: { ANTHROPIC_API_KEY: "sk-ant-crm-key-should-not-be-used" } });
  const made = [];
  const server = createServer(cfg, store, { makeAdapter: { claude_code: (k) => { made.push(k); return okAdapter([]); } } });
  await assert.rejects(server.deps.adapters.claude.complete({ agent, model: "m", system: "", transcript: [], tools: [] }), /No Claude Code API key is set up for AI OS/);
  assert.equal(made.length, 0);
});

test("an agent uses its bound account, else the provider's default account on the runner", async () => {
  const A = "33333333-3333-4333-8333-333333333333";
  const B = "44444444-4444-4444-8444-444444444444";
  const { store, cfg } = await edgeSetup({ accounts: [
    { id: A, runtime: "claude_code", label: "Default", key: "sk-ant-api03-default-aaaaaaaaaaaaaaaaaaaa", is_default: true },
    { id: B, runtime: "claude_code", label: "Second", key: "sk-ant-api03-second-bbbbbbbbbbbbbbbbbbbb" },
  ] });
  const used = [];
  const server = createServer(cfg, store, { makeAdapter: { claude_code: (k) => ({ async complete() { used.push(k); return { text: "hi", toolCalls: [], stop: "end", usage: {} }; } }) } });
  await server.deps.adapters.claude.complete({ agent: makeAgent(), transcript: [] });
  await server.deps.adapters.claude.complete({ agent: makeAgent({ provider_account_id: B }), transcript: [] });
  assert.deepEqual(used, ["sk-ant-api03-default-aaaaaaaaaaaaaaaaaaaa", "sk-ant-api03-second-bbbbbbbbbbbbbbbbbbbb"]);
});
