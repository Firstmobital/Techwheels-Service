// The AI OS agent host: a long-running machine with the official agent CLIs
// installed. It publishes its public key, signs provider accounts in (each in
// its own isolated home), applies credentials sealed for it, checks, tests
// and logs accounts out, and runs agent turns on the real CLIs.
//
// Layout under AI_OS_HOST_DATA (default /data), all 0700/0600:
//   host-id            this host's stable id
//   host-key.json      its private ECDH P-256 key (never leaves the machine)
//   accounts/<id>/     one account: home/ (the CLI's HOME) and secrets/
//   workspaces/<agent> each agent's working directory
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { generateHostKey, keyId, open } from "../../../src/lib/aiOs/seal.js";
import { RUNTIMES } from "../../../src/lib/aiOs/providerCatalog.js";
import { PROFILES, accountPaths, writePrivateFile } from "./profiles.js";
import { openToolBridge } from "./toolBridge.js";
import { startSignIn, SIGN_IN_TIMEOUT_MS } from "./signIn.js";
import { tail } from "./terminal.js";

export const HOST_VERSION = "1.0.0";
const SAFE_ID = /^[0-9a-f-]{36}$/;
// The only parts of this server's environment a CLI ever sees. Never the
// service-role key or anything else the host itself holds.
const PASS_THROUGH = ["PATH", "LANG", "LC_ALL", "TZ", "TERM", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE"];

export function cliBaseEnv(env = process.env) {
  const out = { TERM: "xterm-256color", LANG: env.LANG || "C.UTF-8" };
  for (const k of PASS_THROUGH) if (env[k]) out[k] = env[k];
  out.PATH = [env.AI_OS_CLI_PATH, env.PATH || "/usr/local/bin:/usr/bin:/bin"].filter(Boolean).join(":");
  return out;
}

function ensureDir(d) {
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(d, 0o700); } catch { /* not ours */ }
  return d;
}

/** Run a CLI to completion with a clean environment. */
export function runProcess(file, args, { env, cwd, stdin = null, timeoutMs = 60_000, spawnImpl = spawn, maxBytes = 4 * 1024 * 1024, signal } = {}) {
  return new Promise((resolve) => {
    let stdout = ""; let stderr = ""; let done = false;
    const child = spawnImpl(file, args, { env, cwd, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const end = (r) => { if (!done) { done = true; clearTimeout(t); signal?.removeEventListener?.("abort", onAbort); resolve({ ...r, stdout, stderr, tail: tail(`${stdout}\n${stderr}`) }); } };
    // Stops the whole process group (the CLI and anything it started).
    const kill = () => {
      try { process.kill(-child.pid, "SIGTERM"); } catch { /* gone */ }
      setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }, 3000).unref?.();
    };
    const t = setTimeout(() => { kill(); end({ code: null, timedOut: true }); }, timeoutMs);
    function onAbort() { kill(); end({ code: null, aborted: true }); }
    if (signal?.aborted) { setImmediate(onAbort); } else signal?.addEventListener?.("abort", onAbort, { once: true });
    child.stdout.on("data", (c) => { if (stdout.length < maxBytes) stdout += c; });
    child.stderr.on("data", (c) => { if (stderr.length < 64 * 1024) stderr += c; });
    child.on("error", (err) => end({ code: null, missing: err.code === "ENOENT", error: err.code === "ENOENT" ? `${file} is not installed on this host` : err.message }));
    child.on("close", (code) => end({ code }));
    if (stdin != null) child.stdin.end(stdin); else child.stdin.end();
  });
}

export function createAgentHost({ cfg: _cfg, store, env = process.env, spawnImpl = spawn, profiles = PROFILES, dataDir, log = console, versionTimeoutMs = 20_000 }) {
  const root = ensureDir(dataDir || env.AI_OS_HOST_DATA || "/data");
  const accountsDir = ensureDir(path.join(root, "accounts"));
  const workspacesDir = ensureDir(path.join(root, "workspaces"));
  const base = cliBaseEnv(env);
  const active = new Map(); // op id → sign-in handle
  let hostId = null;
  let key = null;
  let runtimes = {};
  let stopping = false;
  const notFoundWhy = new Map(); // runtime → the reason last logged, so a retry repeats nothing
  const cameBack = new Set(); // runtimes found again whose accounts are not re-checked yet

  function readOrCreate(file, make) {
    try { return fs.readFileSync(file, "utf8").trim(); } catch { /* new */ }
    const v = make();
    fs.writeFileSync(file, v, { mode: 0o600, flag: "wx" });
    return v;
  }

  function accountDir(accountId) {
    if (!SAFE_ID.test(String(accountId))) throw new Error("Bad account id");
    return ensureDir(path.join(accountsDir, accountId));
  }
  function paths(accountId) {
    const p = accountPaths(accountDir(accountId));
    for (const d of [p.home, p.config, p.data, p.state, p.cache]) ensureDir(d);
    return p;
  }
  function profileFor(runtime) {
    const pr = profiles[runtime];
    if (!pr) throw new Error(`Unknown runtime ${runtime}`);
    return pr;
  }
  function envFor(account, p) {
    return { ...base, ...profileFor(account.runtime).env(p, account.auth_method) };
  }
  function runner(account, p) {
    const pr = profileFor(account.runtime);
    return (args, opts = {}) => runProcess(pr.bin, args, { env: envFor(account, p), cwd: p.home, spawnImpl, ...opts });
  }

  async function detectRuntime(id) {
    const pr = profiles[id];
    // Under the data volume, not /tmp: the container's /tmp is noexec and
    // some CLIs (Copilot) unpack and load native addons into their home.
    const tmp = fs.mkdtempSync(path.join(ensureDir(path.join(root, "tmp")), "aios-ver-"));
    const clean = () => fs.rmSync(tmp, { recursive: true, force: true });
    const r = await runProcess(pr.bin, pr.versionArgs, { env: { ...base, HOME: tmp }, cwd: tmp, timeoutMs: versionTimeoutMs, spawnImpl });
    // A CLI that timed out may still be writing there until it is killed.
    try { clean(); } catch { /* again below */ }
    if (r.timedOut) setTimeout(() => { try { clean(); } catch { /* best effort */ } }, 5000).unref();
    if (r.code === 0) {
      notFoundWhy.delete(id);
      return { installed: true, version: (r.stdout || "").trim().split("\n")[0]?.slice(0, 60) || null };
    }
    const why = r.missing ? "binary not found"
      : r.timedOut ? `version check timed out after ${versionTimeoutMs / 1000}s (the CLI may be installed)`
        : `version check failed: ${(r.error || r.tail || `exit code ${r.code}`).slice(0, 200)}`;
    const kind = r.missing ? "missing" : r.timedOut ? "timeout" : "error";
    if (notFoundWhy.get(id) !== kind) {
      notFoundWhy.set(id, kind);
      log.warn?.(`[agent-host] ${id} (${pr.bin}) not available: ${why}`);
    }
    return { installed: false };
  }

  async function detectRuntimes() {
    return Object.fromEntries(await Promise.all(Object.keys(profiles).map(async (id) => [id, await detectRuntime(id)])));
  }

  // A CLI missed at startup (e.g. too slow while the machine booted) is looked
  // for again. CLIs already found are left alone. One at a time: running tasks
  // share this machine.
  async function redetectMissing() {
    for (const id of Object.keys(profiles)) {
      if (stopping) return;
      if (runtimes[id]?.installed) continue;
      const found = await detectRuntime(id);
      if (!found.installed) continue;
      runtimes = { ...runtimes, [id]: found };
      cameBack.add(id);
      log.log?.(`[agent-host] ${id} ${found.version} found again`);
    }
    if (!cameBack.size || stopping) return; // never "online" after the host said offline
    await publish();
    await recheck((a) => cameBack.has(a.runtime));
    cameBack.clear(); // kept when the database failed above: the next pass tries again
  }

  async function publish(status = "online") {
    await store.upsertHost({
      id: hostId, name: (env.AI_OS_HOST_NAME || os.hostname()).slice(0, 80), kind: "agent_host",
      public_key: key.publicKey, key_id: key.keyId, runtimes, version: HOST_VERSION, status,
    });
  }

  async function init() {
    hostId = env.AI_OS_HOST_ID || readOrCreate(path.join(root, "host-id"), () => `agent-host-${crypto.randomBytes(4).toString("hex")}`);
    if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(hostId)) throw new Error("AI_OS_HOST_ID may only use letters, digits and . _ : -");
    const keyFile = path.join(root, "host-key.json");
    let priv;
    try { priv = JSON.parse(fs.readFileSync(keyFile, "utf8")); } catch {
      priv = (await generateHostKey()).privateKey;
      fs.writeFileSync(keyFile, JSON.stringify(priv), { mode: 0o600, flag: "wx" });
    }
    const publicKey = { kty: "EC", crv: "P-256", x: priv.x, y: priv.y };
    key = { privateKey: priv, publicKey, keyId: await keyId(publicKey) };
    runtimes = await detectRuntimes();
    await publish();
    log.log?.(`[agent-host] ${hostId} key ${key.keyId}; runtimes: ${Object.entries(runtimes).filter(([, r]) => r.installed).map(([k, r]) => `${k} ${r.version}`).join(", ") || "none"}`);
    return { hostId, keyId: key.keyId, runtimes };
  }

  async function openFor(account, envelope) {
    return open(key.privateKey, envelope, { hostId, accountId: account.id });
  }

  async function checkAccount(account, p = paths(account.id)) {
    const pr = profileFor(account.runtime);
    if (!runtimes[account.runtime]?.installed) return { status: "failed", detail: `${RUNTIMES[account.runtime].label} is not installed on this host` };
    try {
      pr.prepare?.(p, account.auth_method);
      return await pr.status(p, account.auth_method, runner(account, p));
    } catch (err) { return { status: "failed", detail: String(err.message).slice(0, 300) }; }
  }

  async function saveStatus(account, st, extra = {}) {
    await store.updateAccount(account.id, {
      status: st.status, status_detail: st.detail || null, identity: st.identity ?? undefined,
      last_checked_at: new Date().toISOString(), ...extra,
    });
  }

  // ── One turn on the account's CLI ──────────────────────────────────────────
  // `tools` + `callTool` (optional): the agent's AI OS tools, served to the CLI
  // for this turn through the tool bridge (an MCP server the CLI starts).
  async function runTurn(account, { prompt, system, model, mode = "chat", maxTurns, agentId, signal, timeoutMs = 300_000, tools, callTool, resume }) {
    const pr = profileFor(account.runtime);
    if (!runtimes[account.runtime]?.installed) throw new Error(`${RUNTIMES[account.runtime].label} is not installed on this host`);
    const p = paths(account.id);
    pr.prepare?.(p, account.auth_method);
    const workspace = ensureDir(path.join(workspacesDir, agentId && SAFE_ID.test(agentId) ? agentId : "_test"));
    const bridge = tools?.length && callTool ? await openToolBridge({ baseDir: path.join(root, "tmp"), tools, callTool, callLimitMs: pr.toolCallLimitMs || null, log }) : null;
    const turn = pr.turn({ prompt, system, model, mode, maxTurns, workspace, mcp: bridge?.mcp, ...(resume && pr.canResume ? { resume } : {}) });
    const written = [];
    let r;
    const started = Date.now();
    try {
      for (const f of turn.files || []) { writePrivateFile(f.path, f.content); written.push(f); }
      const maxBytes = account.runtime === "cursor" && tools?.length ? 16 * 1024 * 1024 : undefined;
      r = await runProcess(pr.bin, turn.args, { env: { ...envFor(account, p), ...(turn.env || {}) }, cwd: workspace, timeoutMs, spawnImpl, signal, maxBytes });
      if (r.aborted) throw signal.reason || new Error("aborted");
    } finally {
      for (const f of written) if (f.removeAfter) fs.rmSync(f.path, { force: true });
      await bridge?.close().catch(() => {});
    }
    const mcpCalls = bridge?.calls ?? 0;
    const parsed = pr.parseTurn(r.stdout, { mcpCalls });
    if (parsed.error || r.timedOut || (r.code !== 0 && !parsed.text && !mcpCalls)) {
      const errTail = (r.stderr || "").trim().slice(0, 240);
      let why = parsed.error || (r.timedOut ? "timed out" : r.error || errTail || r.tail || `exited with code ${r.code}`);
      if (parsed.error && errTail && !why.includes(errTail)) why = `${why} (${errTail})`;
      const e = new Error(`${RUNTIMES[account.runtime].label}: ${String(why).slice(0, 400)}`);
      e.signedOut = /sign in|log ?in|auth|unauthori[sz]ed|not logged|credential|expired|401|403/i.test(String(why));
      e.mcpCalls = mcpCalls;
      throw e;
    }
    return { ...parsed, ms: Date.now() - started, mcpCalls };
  }

  // ── Operations ─────────────────────────────────────────────────────────────
  async function opSignIn(op, account) {
    const pr = profileFor(account.runtime);
    if (!runtimes[account.runtime]?.installed) throw new Error(`${RUNTIMES[account.runtime].label} is not installed on this host`);
    const p = paths(account.id);
    pr.prepare?.(p, "browser");
    const expiresAt = new Date(op.expires_at).getTime();
    const handle = startSignIn({
      file: pr.bin, args: pr.signIn.args, env: { ...base, ...pr.env(p, "browser") }, cwd: p.home, spawnImpl,
      needsDeviceCode: pr.signIn.needsDeviceCode, tokenPattern: pr.signIn.tokenPattern, enterKey: pr.signIn.enterKey,
      completeWhen: pr.signIn.completeWhen ? () => pr.signIn.completeWhen(p) : null,
      timeoutMs: Math.max(30_000, Math.min(SIGN_IN_TIMEOUT_MS, expiresAt - Date.now())),
      onPage: (page) => {
        store.updateOp(op.id, {
          status: "awaiting_user", url: page.url, user_code: page.userCode, needs_code: page.needsCode,
          message: page.needsCode ? "Waiting for the code the sign-in page shows" : page.userCode ? "Waiting for you to enter the code on the sign-in page" : "Waiting for you to finish signing in",
        }).catch((err) => log.warn?.("[agent-host] page", err.message));
      },
    });
    active.set(op.id, handle);
    await store.updateOp(op.id, { message: "Starting the sign-in; its page can take up to half a minute" });
    const poll = setInterval(async () => {
      try {
        const cur = await store.getOp(op.id);
        if (!cur || ["cancelled", "expired"].includes(cur.status)) return handle.cancel("Cancelled");
        if (cur.code_sealed && !cur.code_taken) {
          await store.updateOp(op.id, { code_taken: true, message: "Checking the code" });
          const { code } = await openFor(account, cur.code_sealed);
          handle.enterCode(code);
        }
      } catch (err) { log.warn?.("[agent-host] sign-in poll", err.message); }
    }, 2000);
    let result;
    try { result = await handle.done; } finally { clearInterval(poll); active.delete(op.id); }
    if (result.cancelled) {
      const st = await checkAccount(account, p);
      await saveStatus(account, st);
      return { status: "cancelled", message: "Cancelled" };
    }
    if (!result.ok) {
      const st = await checkAccount(account, p);
      await saveStatus(account, st.status === "signed_in" ? st : { status: "needs_sign_in", detail: String(result.error || "Sign-in failed").slice(0, 300) });
      return { status: "failed", error: result.error || "Sign-in failed" };
    }
    await pr.afterSignIn(p, result);
    const st = await checkAccount(account, p);
    await saveStatus(account, st, st.status === "signed_in" || st.status === "unconfirmed" ? { last_signed_in_at: new Date().toISOString() } : {});
    return st.status === "signed_in" || st.status === "unconfirmed"
      ? { status: "succeeded", message: st.identity ? `Signed in as ${st.identity}` : "Signed in" }
      : { status: "failed", error: st.detail || "The sign-in did not stick" };
  }

  async function opApply(op, account) {
    const full = await store.getAccount(account.id, { withCredential: true });
    if (!full?.sealed_credential) throw new Error("No credential to apply");
    const { method, credential } = await openFor(account, full.sealed_credential);
    if (method !== account.auth_method || typeof credential !== "string") throw new Error("The sealed credential does not match this account");
    const pr = profileFor(account.runtime);
    const p = paths(account.id);
    pr.prepare?.(p, account.auth_method);
    await pr.apply(p, account.auth_method, credential, runner(account, p));
    const st = await checkAccount(account, p);
    await saveStatus(account, st, st.status === "signed_in" || st.status === "unconfirmed" ? { last_signed_in_at: new Date().toISOString() } : {});
    return { status: st.status === "failed" || st.status === "needs_sign_in" ? "failed" : "succeeded", message: st.detail || "Credential in place", error: st.status === "failed" ? st.detail : undefined };
  }

  async function opCheck(op, account) {
    const st = await checkAccount(account);
    await saveStatus(account, st);
    return { status: "succeeded", message: st.identity ? `${st.status.replace("_", " ")}: ${st.identity}` : st.detail || st.status.replace("_", " ") };
  }

  async function opTest(op, account) {
    const pr = profileFor(account.runtime);
    const at = new Date().toISOString();
    try {
      const r = await runTurn(account, { prompt: pr.testTurn.prompt, mode: "chat", maxTurns: 1, timeoutMs: 120_000 });
      const detail = `Answered in ${(r.ms / 1000).toFixed(1)}s${r.model ? ` (${r.model})` : ""}`;
      await store.updateAccount(account.id, { last_test_at: at, last_test_ok: true, last_test_detail: detail,
        ...(account.status !== "signed_in" ? { status: "signed_in", status_detail: null, last_checked_at: at } : {}) });
      return { status: "succeeded", message: detail, result: { reply: String(r.text).slice(0, 80) } };
    } catch (err) {
      await store.updateAccount(account.id, { last_test_at: at, last_test_ok: false, last_test_detail: String(err.message).slice(0, 300),
        ...(err.signedOut ? { status: "expired", status_detail: "The provider refused the sign-in" } : {}) });
      return { status: "failed", error: String(err.message).slice(0, 600) };
    }
  }

  async function forget(account) {
    const pr = profiles[account.runtime];
    const dir = path.join(accountsDir, account.id);
    if (pr?.logoutArgs && fs.existsSync(dir)) {
      const p = accountPaths(dir);
      await runProcess(pr.bin, pr.logoutArgs, { env: { ...base, ...pr.env(p, account.auth_method) }, cwd: p.home, timeoutMs: 30_000, spawnImpl }).catch(() => {});
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  async function opLogout(op, account) {
    await forget(account);
    await store.updateAccount(account.id, { status: "signed_out", status_detail: null, identity: null, last_checked_at: new Date().toISOString(),
      ...(account.auth_method !== "browser" ? { sealed_credential: null } : {}) });
    return { status: "succeeded", message: "Signed out and removed from this host" };
  }

  function remember(account) {
    try { fs.writeFileSync(path.join(accountDir(account.id), "account.json"), JSON.stringify({ runtime: account.runtime, auth_method: account.auth_method }), { mode: 0o600 }); } catch { /* best effort */ }
  }

  const HANDLERS = { sign_in: opSignIn, apply: opApply, check: opCheck, test: opTest, logout: opLogout };

  async function handle(op) {
    const finish = (r) => store.updateOp(op.id, {
      status: r.status, message: r.message ? String(r.message).slice(0, 300) : undefined, error: r.error ? String(r.error).slice(0, 600) : null,
      result: r.result || {}, finished_at: new Date().toISOString(),
    }, { onlyIfOpen: true });
    try {
      const account = await store.getAccount(op.account_id);
      if (!account) return await finish({ status: "cancelled", message: "The account was removed" });
      remember(account);
      const r = await HANDLERS[op.kind](op, account);
      await finish(r);
    } catch (err) {
      log.warn?.(`[agent-host] ${op.kind}`, err.message);
      await finish({ status: "failed", error: err.message }).catch(() => {});
    }
  }

  const inflight = new Set();
  async function tick() {
    const free = 6 - inflight.size;
    if (free <= 0) return;
    const ops = await store.claimHostOps(hostId, free);
    for (const op of ops) {
      const p = handle(op).finally(() => inflight.delete(p));
      inflight.add(p);
    }
  }

  // Accounts removed in the CRM: log the CLI out and delete their homes.
  async function collectGarbage() {
    const live = new Set((await store.listHostAccounts(hostId)).map((a) => a.id));
    for (const name of fs.readdirSync(accountsDir)) {
      if (!SAFE_ID.test(name) || live.has(name)) continue;
      const meta = (() => { try { return JSON.parse(fs.readFileSync(path.join(accountsDir, name, "account.json"), "utf8")); } catch { return {}; } })();
      await forget({ id: name, runtime: meta.runtime, auth_method: meta.auth_method }).catch(() => {});
    }
  }

  // Periodic sign-in checks (no prompt, no cost).
  const recheckAll = () => recheck(() => true);
  async function recheck(wanted) {
    for (const a of await store.listHostAccounts(hostId)) {
      if (!wanted(a)) continue;
      if (["signing_in", "signed_out", "pending"].includes(a.status)) continue;
      const st = await checkAccount(a);
      if (st.status !== a.status || (st.identity && st.identity !== a.identity)) await saveStatus(a, st);
      else await store.updateAccount(a.id, { last_checked_at: new Date().toISOString() });
    }
  }

  return {
    init, tick, publish, collectGarbage, recheckAll, redetectMissing, runTurn, detectRuntimes,
    get hostId() { return hostId; },
    get busy() { return inflight.size > 0; }, // provider work or a sign-in in progress
    get keyId() { return key?.keyId; },
    get runtimes() { return runtimes; },
    remember,
    cancelAll(reason = "Host stopping") { stopping = true; for (const h of active.values()) h.cancel(reason); },
    openFor,
  };
}
