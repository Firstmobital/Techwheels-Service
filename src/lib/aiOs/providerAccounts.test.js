// Provider account sealing and catalogue (AI Providers section).
import test from "node:test";
import assert from "node:assert/strict";
import { generateHostKey, isEnvelope, keyId, open, seal } from "./seal.js";
import { AUTH_METHODS, RUNTIMES, RUNTIME_IDS, credentialProblem, methodsFor, runtimeForProvider } from "./providerCatalog.js";
import { AGENT_HOST_PROVIDERS, ENVIRONMENTS, PROVIDERS, validateAgentSecurity } from "./constants.js";

test("a credential sealed in the browser opens only with the host key, host and account", async () => {
  const { publicKey, privateKey } = await generateHostKey();
  assert.equal(publicKey.d, undefined);
  const env = await seal(publicKey, { method: "api_key", credential: "sk-test" }, { hostId: "vm-1", accountId: "a1" });
  assert.ok(isEnvelope(env));
  assert.equal(env.key_id, await keyId(publicKey));
  assert.ok(!JSON.stringify(env).includes("sk-test"));
  assert.deepEqual(await open(privateKey, env, { hostId: "vm-1", accountId: "a1" }), { method: "api_key", credential: "sk-test" });
  await assert.rejects(open(privateKey, env, { hostId: "vm-1", accountId: "a2" }));
  await assert.rejects(open(privateKey, env, { hostId: "vm-2", accountId: "a1" }));
  const other = await generateHostKey();
  await assert.rejects(open(other.privateKey, env, { hostId: "vm-1", accountId: "a1" }));
});

test("every CLI runtime offers account sign-in on an agent host; the serverless runner takes API keys only", () => {
  for (const id of RUNTIME_IDS) {
    const cli = RUNTIMES[id].agentHost !== false;
    if (cli) assert.ok(methodsFor(id, "agent_host").includes("browser"), id);
    else assert.deepEqual(methodsFor(id, "agent_host"), [], id);
    for (const m of methodsFor(id, "edge")) assert.equal(m, "api_key");
    assert.equal(runtimeForProvider(RUNTIMES[id].crmProvider), id);
    assert.ok(PROVIDERS[RUNTIMES[id].crmProvider], `${id} is an agent provider`);
    assert.equal(AGENT_HOST_PROVIDERS.includes(RUNTIMES[id].crmProvider), cli, id);
    for (const m of Object.keys(RUNTIMES[id].methods)) assert.ok(AUTH_METHODS[m], m);
  }
  assert.equal(credentialProblem("copilot", "github_token", "ghp_abcdefghijklmnopqrstuvwxyz"), "Classic ghp_ tokens are not accepted by Copilot. Use a fine-grained token.");
  assert.equal(credentialProblem("codex", "auth_json", "{\"tokens\":{}}"), null);
  assert.match(credentialProblem("codex", "auth_json", "nope"), /JSON/);
  assert.match(credentialProblem("claude_code", "browser", "x"), /not available/);
});

test("agent host environment: CLI-only providers need it, CRM Native cannot use it", () => {
  assert.ok(ENVIRONMENTS.agent_host);
  const base = { execution_environment: "agent_host", provider: "GitHub Copilot", access: {}, monthly_budget_usd: 10, engine_config: {} };
  assert.deepEqual(validateAgentSecurity(base), []);
  assert.deepEqual(validateAgentSecurity({ ...base, provider: "Cursor" }), []);
  assert.match(validateAgentSecurity({ ...base, execution_environment: "techwheels_runner" }).join(" "), /agent host/);
  assert.match(validateAgentSecurity({ ...base, provider: "Custom" }).join(" "), /no CLI/);
});
