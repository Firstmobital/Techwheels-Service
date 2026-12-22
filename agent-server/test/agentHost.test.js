// The agent host: account sign-in through a CLI's own login (under a real
// pseudo-terminal), sealed credentials, checks, tests, logout, clean-up, and
// turns on the signed-in CLI. Uses fake `claude` / `codex` CLIs (test/fakeCli).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentHost, cliBaseEnv } from "../src/runtimes/host.js";
import { createCliAdapter, transcriptPrompt, MAX_CLI_TURNS } from "../src/runtimes/accounts.js";
import { asksForCode, deviceCode, signInLinks, tail } from "../src/runtimes/terminal.js";
import { startSignIn } from "../src/runtimes/signIn.js";
import { isEnvelope, open, seal, generateHostKey } from "../../src/lib/aiOs/seal.js";
import { credentialProblem, methodsFor } from "../../src/lib/aiOs/providerCatalog.js";
import { createMemoryStore, makeAgent } from "./memoryStore.js";
import { selectExecutor } from "../src/harness.js";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fakeCli");
const NODE_DIR = path.dirname(process.execPath);
const HAS_SCRIPT = fs.existsSync("/usr/bin/script") || fs.existsSync("/bin/script");
const until = async (fn, ms = 15_000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 100)); } };
const CLAUDE_ACCT = "aaaaaaaa-0000-4000-8000-000000000001";
const CODEX_ACCT = "aaaaaaaa-0000-4000-8000-000000000002";
const CODEX_KEY_ACCT = "aaaaaaaa-0000-4000-8000-000000000003";

async function newHost(store, extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aios-host-"));
  const env = { PATH: "/usr/bin:/bin", AI_OS_CLI_PATH: `${FAKE}:${NODE_DIR}`, AI_OS_HOST_ID: "host-test", AI_OS_HOST_NAME: "Test host",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-secret", ANTHROPIC_API_KEY: "crm-own-key", ...extraEnv };
  const host = createAgentHost({ cfg: {}, store, env, dataDir, log: { log() {}, warn() {} } });
  await host.init();
  return { host, dataDir };
}
function addAccount(store, a) {
  store._s.accounts.push({ host_id: "host-test", status: "pending", credential_revision: 0, is_default: false, label: a.runtime, ...a });
}
function addOp(store, o) {
  const op = { id: `op-${store._s.ops.length + 1}`, host_id: "host-test", status: "pending", code_taken: false, needs_code: false, expires_at: new Date(Date.now() + 600_000).toISOString(), ...o };
  store._s.ops.push(op);
  return op;
}

test("terminal output: links (not local callbacks), device codes, paste prompts, masking", () => {
  const out = "\x1b[1mOpen\x1b[0m http://localhost:1455/cb then https://auth.openai.com/codex/device\r\n   ABCD-12345 \r\nhttps://x.example/a?redirect_uri=http%3A%2F%2F127.0.0.1%3A9%2Fcb";
  assert.deepEqual(signInLinks(out), ["https://auth.openai.com/codex/device"]);
  assert.equal(deviceCode(out), "ABCD-12345");
  assert.equal(deviceCode("https://github.com/login/device?code=WXYZ-9876"), null, "never a code inside a link");
  assert.equal(deviceCode("WARN home /data/accounts/bbbbbbbb-0000-4000-8000-000000000001/home is new\n  3H8G-M0YU8"), "3H8G-M0YU8", "never part of a UUID or path");
  assert.equal(asksForCode("Paste code here if prompted >"), true);
  assert.equal(asksForCode("https://claude.ai/oauth/authorize?code=true&x=1"), true);
  assert.equal(asksForCode("Waiting for browser authentication..."), false);
  const t = tail("bad sk-ant-oat01-SECRETSECRETSECRET and github_pat_ABCDEFGHIJKLMNOP and GOOD-CODE", 6, ["GOOD-CODE"]);
  assert.doesNotMatch(t, /SECRETSECRET|ABCDEFGHIJKLMNOP|GOOD-CODE/);
});

test("sealed logins open only on the host and account they were sealed for", async () => {
  const k = await generateHostKey();
  const other = await generateHostKey();
  const env = await seal(k.publicKey, { method: "api_key", credential: "sk-secret" }, { hostId: "h1", accountId: "a1" });
  assert.ok(isEnvelope(env));
  assert.doesNotMatch(JSON.stringify(env), /sk-secret/);
  assert.deepEqual(await open(k.privateKey, env, { hostId: "h1", accountId: "a1" }), { method: "api_key", credential: "sk-secret" });
  await assert.rejects(open(k.privateKey, env, { hostId: "h1", accountId: "a2" }));
  await assert.rejects(open(k.privateKey, env, { hostId: "h2", accountId: "a1" }));
  await assert.rejects(open(other.privateKey, env, { hostId: "h1", accountId: "a1" }), /different machine key/);
});

test("catalogue: methods per host kind and pasted credential checks", () => {
  assert.deepEqual(methodsFor("claude_code", "edge"), ["api_key"]);
  assert.deepEqual(methodsFor("copilot", "edge"), []);
  assert.ok(methodsFor("copilot", "agent_host").includes("browser"));
  assert.equal(credentialProblem("copilot", "github_token", "ghp_abcdefghijklmnopqrstuvwxyz"), "Classic ghp_ tokens are not accepted by Copilot. Use a fine-grained token.");
  assert.equal(credentialProblem("claude_code", "setup_token", `sk-ant-oat01-${"x".repeat(30)}`), null);
  assert.match(credentialProblem("codex", "auth_json", "{not json"), /valid JSON/);
  assert.match(credentialProblem("claude_code", "browser", "x"), /not available/);
});

test("the CLI environment is an allow-list: no service-role key, no CRM keys", () => {
  const env = cliBaseEnv({ PATH: "/bin", SUPABASE_SERVICE_ROLE_KEY: "s", ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "o", HTTPS_PROXY: "http://p", AI_OS_CLI_PATH: "/opt/cli" });
  assert.equal(env.SUPABASE_SERVICE_ROLE_KEY, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.HTTPS_PROXY, "http://p");
  assert.equal(env.PATH, "/opt/cli:/bin");
});

test("sign-in engine: relays the page, takes one pasted code, finishes on the token", { skip: !HAS_SCRIPT }, async () => {
  const pages = [];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aios-si-"));
  const h = startSignIn({ file: "claude", args: ["setup-token"], env: { PATH: `${FAKE}:${NODE_DIR}:/usr/bin:/bin`, HOME: home, TERM: "xterm" }, cwd: home,
    tokenPattern: /sk-ant-oat\d+-[A-Za-z0-9_-]{20,}/, enterKey: "\r", onPage: (p) => pages.push(p), timeoutMs: 20_000 });
  await until(() => h.page()?.needsCode);
  assert.match(h.page().url, /^https:\/\/claude\.ai\/oauth\/authorize/);
  assert.throws(() => h.enterCode("bad code with spaces\u0001"), /characters/);
  h.enterCode("GOOD-CODE#state");
  assert.throws(() => h.enterCode("again"), /already sent/);
  const r = await h.done;
  assert.equal(r.ok, true);
  assert.match(r.token, /^sk-ant-oat01-A{40}$/);
  assert.ok(pages.length >= 1);
});

test("agent host: Claude Code account sign-in end to end (sealed code), check, test, turn, logout, clean-up", { skip: !HAS_SCRIPT }, async () => {
  const store = createMemoryStore({});
  const { host, dataDir } = await newHost(store);
  const row = store._s.hosts.find((h) => h.id === "host-test");
  assert.equal(row.kind, "agent_host");
  assert.equal(row.runtimes.claude_code.installed, true);
  assert.equal(row.runtimes.copilot.installed, false);
  assert.equal(row.public_key.d, undefined, "the private key is never published");
  assert.equal(fs.statSync(path.join(dataDir, "host-key.json")).mode & 0o777, 0o600);

  addAccount(store, { id: CLAUDE_ACCT, runtime: "claude_code", auth_method: "browser", status: "signing_in" });
  const op = addOp(store, { account_id: CLAUDE_ACCT, kind: "sign_in" });
  await host.tick();
  const waiting = await until(() => { const o = store._s.ops.find((x) => x.id === op.id); return o.status === "awaiting_user" && o.needs_code ? o : null; });
  assert.match(waiting.url, /^https:\/\/claude\.ai\/oauth\/authorize/);
  // The person pastes the code; the CRM seals it to the host.
  store._s.ops.find((x) => x.id === op.id).code_sealed = await seal(row.public_key, { code: "GOOD-CODE#state" }, { hostId: "host-test", accountId: CLAUDE_ACCT });
  await until(() => store._s.ops.find((x) => x.id === op.id).status === "succeeded", 20_000);
  const acct = store._s.accounts.find((a) => a.id === CLAUDE_ACCT);
  assert.equal(acct.status, "signed_in");
  assert.ok(acct.last_signed_in_at);
  const tokenFile = path.join(dataDir, "accounts", CLAUDE_ACCT, "secrets", "token");
  assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(dataDir, "accounts", CLAUDE_ACCT)).mode & 0o777, 0o700);

  // Test connection: a real (fake) CLI prompt.
  const t = addOp(store, { account_id: CLAUDE_ACCT, kind: "test" });
  await host.tick();
  await until(() => store._s.ops.find((x) => x.id === t.id).status === "succeeded");
  assert.equal(store._s.accounts.find((a) => a.id === CLAUDE_ACCT).last_test_ok, true);

  // An agent bound to the account runs on the CLI, in its own workspace, without tools by default.
  const agent = makeAgent({ provider: "Claude Code", execution_environment: "agent_host", provider_account_id: CLAUDE_ACCT });
  const adapter = createCliAdapter({ host, store });
  assert.equal(selectExecutor(agent, { cliAdapter: adapter, cfg: {} }, {}).adapter, adapter);
  const res = await adapter.complete({ agent, system: "Be brief.", transcript: [{ role: "user", text: "Hello" }] });
  assert.equal(res.text, `OK (no tools) cwd=${agent.id}`);
  assert.equal(res.usage.cost_usd, 0, "a subscription sign-in is not billed per token");
  assert.equal(res.stop, "end");

  // The CLI never saw the host's own secrets or the CRM's keys.
  const seen = fs.readFileSync(path.join(dataDir, "accounts", CLAUDE_ACCT, "home", ".claude-env.jsonl"), "utf8");
  assert.doesNotMatch(seen, /SUPABASE_SERVICE_ROLE_KEY|"ANTHROPIC_API_KEY"/);
  assert.match(seen, /CLAUDE_CODE_OAUTH_TOKEN/);

  // Log out: the home goes, the account says signed out, the agent stops with a clear reason.
  const lo = addOp(store, { account_id: CLAUDE_ACCT, kind: "logout" });
  await host.tick();
  await until(() => store._s.ops.find((x) => x.id === lo.id).status === "succeeded");
  assert.equal(fs.existsSync(path.join(dataDir, "accounts", CLAUDE_ACCT)), false);
  assert.equal(store._s.accounts.find((a) => a.id === CLAUDE_ACCT).status, "signed_out");
  await assert.rejects(adapter.complete({ agent, system: "", transcript: [{ role: "user", text: "x" }] }), /is signed out/);
});

test("agent host: a wrong code fails the sign-in and the account is left needing sign-in", { skip: !HAS_SCRIPT }, async () => {
  const store = createMemoryStore({});
  const { host } = await newHost(store);
  const pub = store._s.hosts[0].public_key;
  addAccount(store, { id: CLAUDE_ACCT, runtime: "claude_code", auth_method: "browser", status: "signing_in" });
  const op = addOp(store, { account_id: CLAUDE_ACCT, kind: "sign_in" });
  await host.tick();
  await until(() => store._s.ops.find((x) => x.id === op.id).status === "awaiting_user");
  store._s.ops.find((x) => x.id === op.id).code_sealed = await seal(pub, { code: "WRONG" }, { hostId: "host-test", accountId: CLAUDE_ACCT });
  await until(() => store._s.ops.find((x) => x.id === op.id).status === "failed", 20_000);
  const o = store._s.ops.find((x) => x.id === op.id);
  assert.match(o.error, /Invalid code/);
  assert.doesNotMatch(o.error, /WRONG/, "the pasted code is masked");
  assert.equal(store._s.accounts.find((a) => a.id === CLAUDE_ACCT).status, "needs_sign_in");
});

test("agent host: Codex device sign-in and a sealed API key; several accounts stay separate", { skip: !HAS_SCRIPT }, async () => {
  const store = createMemoryStore({});
  const { host, dataDir } = await newHost(store);
  const pub = store._s.hosts[0].public_key;
  addAccount(store, { id: CODEX_ACCT, runtime: "codex", auth_method: "browser", status: "signing_in" });
  const op = addOp(store, { account_id: CODEX_ACCT, kind: "sign_in" });
  await host.tick();
  const w = await until(() => { const o = store._s.ops.find((x) => x.id === op.id); return o.user_code ? o : null; });
  assert.deepEqual([w.url, w.user_code, w.needs_code], ["https://auth.openai.com/codex/device", "ABCD-12345", false]);
  await until(() => store._s.ops.find((x) => x.id === op.id).status === "succeeded", 20_000);
  assert.deepEqual([store._s.accounts[0].status, store._s.accounts[0].identity], ["signed_in", "ChatGPT account"]);

  // A second Codex account with an API key, sealed in the browser.
  const sealed = await seal(pub, { method: "api_key", credential: "sk-test-key-0123456789abcdefghij" }, { hostId: "host-test", accountId: CODEX_KEY_ACCT });
  addAccount(store, { id: CODEX_KEY_ACCT, runtime: "codex", auth_method: "api_key", sealed_credential: sealed, credential_revision: 1 });
  const ap = addOp(store, { account_id: CODEX_KEY_ACCT, kind: "apply" });
  await host.tick();
  await until(() => store._s.ops.find((x) => x.id === ap.id).status === "succeeded");
  assert.deepEqual([store._s.accounts[1].status, store._s.accounts[1].identity], ["signed_in", "API key"]);
  const a1 = JSON.parse(fs.readFileSync(path.join(dataDir, "accounts", CODEX_ACCT, "home", ".codex", "auth.json"), "utf8"));
  const a2 = JSON.parse(fs.readFileSync(path.join(dataDir, "accounts", CODEX_KEY_ACCT, "home", ".codex", "auth.json"), "utf8"));
  assert.ok(a1.tokens && !a1.OPENAI_API_KEY);
  assert.equal(a2.OPENAI_API_KEY, "sk-test-key-0123456789abcdefghij");

  // Workspace mode lets Codex write in the agent's workspace; chat mode is read-only.
  const adapter = createCliAdapter({ host, store });
  const chat = await adapter.complete({ agent: makeAgent({ provider: "Codex", execution_environment: "agent_host", provider_account_id: CODEX_ACCT }), system: "", transcript: [{ role: "user", text: "hi" }] });
  assert.equal(chat.text, "OK sandbox=read-only");
  const ws = await adapter.complete({ agent: makeAgent({ provider: "Codex", execution_environment: "agent_host", provider_account_id: CODEX_KEY_ACCT, engine_config: { cli_mode: "workspace" } }), system: "", transcript: [{ role: "user", text: "hi" }] });
  assert.equal(ws.text, "OK sandbox=workspace-write");
  // No account chosen: the host's default Codex account. A mismatched provider is refused.
  const dflt = await adapter.complete({ agent: makeAgent({ provider: "Codex", execution_environment: "agent_host", provider_account_id: null }), system: "", transcript: [{ role: "user", text: "hi" }] });
  assert.match(dflt.provider, /^Codex \(/);
  await assert.rejects(adapter.complete({ agent: makeAgent({ provider: "Gemini", execution_environment: "agent_host", provider_account_id: CODEX_ACCT }), system: "", transcript: [{ role: "user", text: "hi" }] }), /Gemini.*Codex account/);
  await assert.rejects(adapter.complete({ agent: makeAgent({ provider: "Cursor", execution_environment: "agent_host", provider_account_id: null }), system: "", transcript: [{ role: "user", text: "hi" }] }), /No Cursor account/);

  // Removed in the CRM: the host logs the CLI out and deletes the home.
  store._s.accounts = store._s.accounts.filter((a) => a.id !== CODEX_KEY_ACCT);
  await host.collectGarbage();
  assert.equal(fs.existsSync(path.join(dataDir, "accounts", CODEX_KEY_ACCT)), false);
  assert.equal(fs.existsSync(path.join(dataDir, "accounts", CODEX_ACCT)), true);
});

test("agent host only claims tasks of agents whose account it holds", async () => {
  const store = createMemoryStore({});
  addAccount(store, { id: CODEX_ACCT, runtime: "codex", auth_method: "browser", status: "signed_in" });
  store._s.accounts.push({ id: "elsewhere", host_id: "other-host", runtime: "codex", status: "signed_in" });
  const mine = makeAgent({ provider: "Codex", execution_environment: "agent_host", provider_account_id: CODEX_ACCT });
  const theirs = makeAgent({ execution_environment: "agent_host", provider_account_id: "elsewhere" });
  store._s.agents.push(mine, theirs);
  store._s.tasks.push({ id: "t1", agent_id: mine.id, status: "queued", priority: 0, attempts: 0 }, { id: "t2", agent_id: theirs.id, status: "queued", priority: 0, attempts: 0 });
  const got = await store.claimTasks("r", ["agent_host"], 5, "host-test");
  assert.deepEqual(got.map((t) => t.id), ["t1"]);
  // No account chosen: any usable account of the agent's provider on this host.
  const unboundCodex = makeAgent({ execution_environment: "agent_host", provider: "Codex", provider_account_id: null });
  const unboundGemini = makeAgent({ execution_environment: "agent_host", provider: "Gemini", provider_account_id: null });
  store._s.agents.push(unboundCodex, unboundGemini);
  store._s.tasks.push({ id: "t3", agent_id: unboundCodex.id, status: "queued", priority: 0, attempts: 0 }, { id: "t4", agent_id: unboundGemini.id, status: "queued", priority: 0, attempts: 0 });
  assert.deepEqual((await store.claimTasks("r", ["agent_host"], 5, "host-test")).map((t) => t.id), ["t3"]);
});

test("the conversation becomes one prompt, newest kept when long", () => {
  assert.equal(transcriptPrompt([{ role: "user", text: "Hi" }]), "Hi");
  const p = transcriptPrompt([{ role: "user", text: "a" }, { role: "assistant", text: "b" }, { role: "user", text: "c" }]);
  assert.match(p, /\[User\]\na[\s\S]*\[You, earlier\]\nb[\s\S]*\[User\]\nc[\s\S]*Reply to the latest message/);
  const long = transcriptPrompt([{ role: "user", text: "x".repeat(200_000) }, { role: "user", text: "last" }]);
  assert.ok(long.length < 95_000);
  assert.match(long, /last/);
});

test("cli adapter: the agent's own turn limit reaches the CLI, up to the registry maximum", async () => {
  const seen = [];
  const account = { id: "a1", runtime: "claude_code", status: "connected", host_id: "h1", auth_method: "browser", label: "x" };
  const host = { hostId: "h1", runTurn: async (_acct, opts) => { seen.push(opts.maxTurns); return { text: "ok" }; } };
  const store = { getAccount: async () => account, defaultAccount: async () => account, updateAccount: async () => {} };
  const adapter = createCliAdapter({ host, store });
  const run = (max_turns) => adapter.complete({ agent: { id: "ag", provider: "Claude Code", provider_account_id: "a1", max_turns }, system: "", transcript: [{ role: "user", text: "hi" }] });
  await run(50); await run(30); await run(undefined); await run(80);
  assert.deepEqual(seen, [50, 30, 8, MAX_CLI_TURNS]);
  assert.equal(MAX_CLI_TURNS, 50);
});
