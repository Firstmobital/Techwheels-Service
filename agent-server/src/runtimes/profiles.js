// How AI OS drives each official agent CLI on an agent host: where an
// account's sign-in lives (one isolated home per account), the CLI's own
// sign-in command, how a pasted credential is put in place, how sign-in is
// checked, how to log out, and how one turn runs headless.
//
// Behaviour follows each CLI's documented commands; nothing here talks to a
// provider directly except through its CLI.
import fs from "node:fs";
import path from "node:path";

const TOKEN_FILE = "token";   // inside <account>/secrets
const KEY_FILE = "api_key";

export function readSecretFile(dir, name) {
  try { return fs.readFileSync(path.join(dir, "secrets", name), "utf8").trim() || null; } catch { return null; }
}
export function writeSecretFile(dir, name, value) {
  const d = path.join(dir, "secrets");
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const file = path.join(d, name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, String(value).trim(), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
export function writePrivateFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "")); } catch { return null; } };

/** Directories of one account: `dir` (0700) holds `home` (the CLI's HOME) and `secrets`. */
export function accountPaths(dir) {
  const home = path.join(dir, "home");
  return {
    dir, home,
    config: path.join(home, ".config"),
    data: path.join(home, ".local", "share"),
    state: path.join(home, ".local", "state"),
    cache: path.join(home, ".cache"),
  };
}

// Variables every CLI run gets on top of the host's minimal environment.
function homeEnv(p) {
  return {
    HOME: p.home, XDG_CONFIG_HOME: p.config, XDG_DATA_HOME: p.data, XDG_STATE_HOME: p.state, XDG_CACHE_HOME: p.cache,
    // No self-updates or telemetry from inside AI OS.
    DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", COPILOT_AUTO_UPDATE: "false",
    NO_UPDATE_NOTIFIER: "1", OPENCODE_DISABLE_AUTOUPDATE: "true", GEMINI_CLI_DISABLE_AUTOUPDATER: "true",
    NO_OPEN_BROWSER: "1", BROWSER: "false", NO_BROWSER: "true",
  };
}

// The AI OS tool bridge as an MCP server, in each CLI's own configuration format.
// `mcp` is { name, command, args, env, dir } from toolBridge.js (or absent).
const mcpServersJson = (mcp) => ({ [mcp.name]: { command: mcp.command, args: mcp.args, env: mcp.env } });
const tomlString = (v) => JSON.stringify(String(v));
const tomlTable = (o) => `{${Object.entries(o).map(([k, v]) => `${k}=${tomlString(v)}`).join(",")}}`;
export function mcpConfigFile(mcp, name, content) {
  const file = path.join(mcp.dir, name);
  return { path: file, content: typeof content === "string" ? content : JSON.stringify(content) };
}

const lastJsonLine = (out) => {
  const ls = String(out || "").trim().split("\n").reverse();
  for (const l of ls) { const t = l.trim(); if (t.startsWith("{")) { try { return JSON.parse(t); } catch { /* not JSON */ } } }
  return null;
};
const jsonLines = (out) => String(out || "").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

const OK_PROMPT = "Reply with the single word OK and nothing else.";

export const PROFILES = {
  // ── Claude Code ────────────────────────────────────────────────────────────
  claude_code: {
    bin: "claude",
    versionArgs: ["--version"],
    env(p, method) {
      const e = { ...homeEnv(p), CLAUDE_CONFIG_DIR: path.join(p.home, ".claude"), SHELL: "/bin/sh" };
      const token = readSecretFile(p.dir, TOKEN_FILE);
      const key = readSecretFile(p.dir, KEY_FILE);
      if ((method === "browser" || method === "setup_token") && token) e.CLAUDE_CODE_OAUTH_TOKEN = token;
      if (method === "api_key" && key) e.ANTHROPIC_API_KEY = key;
      return e;
    },
    // `claude setup-token`: a link to Claude's sign-in page, then the code from
    // that page pasted back; prints a long-lived token once accepted.
    signIn: { args: ["setup-token"], tokenPattern: /sk-ant-oat\d+-[A-Za-z0-9_-]{20,}/, enterKey: "\r" },
    afterSignIn(p, result) {
      if (!result.token) throw new Error("Claude did not return a sign-in token");
      writeSecretFile(p.dir, TOKEN_FILE, result.token);
    },
    apply(p, method, value) {
      writeSecretFile(p.dir, method === "api_key" ? KEY_FILE : TOKEN_FILE, value);
    },
    async status(p, method, run) {
      if (!readSecretFile(p.dir, method === "api_key" ? KEY_FILE : TOKEN_FILE)) return { status: "needs_sign_in", detail: "No sign-in on this host" };
      const r = await run(["auth", "status", "--json"], { timeoutMs: 20_000 });
      const j = lastJsonLine(r.stdout);
      if (j?.loggedIn === true) return { status: "signed_in", identity: j.email || j.account?.email || j.orgName || null };
      if (j?.loggedIn === false) return { status: "needs_sign_in", detail: "Claude Code reports it is not signed in" };
      return { status: "unconfirmed", detail: "Claude Code could not confirm the sign-in; use Test" };
    },
    logoutArgs: null, // A setup token is revoked from claude.ai settings; the host deletes its copy.
    turn({ prompt, system, model, mode, maxTurns, mcp }) {
      const args = ["-p", prompt, "--output-format", "json", "--max-turns", String(maxTurns || 8),
        "--strict-mcp-config", "--no-session-persistence", "--settings", JSON.stringify({ disableAllHooks: true })];
      if (system) args.push("--append-system-prompt", system);
      if (model) args.push("--model", model);
      if (mode === "workspace") args.push("--permission-mode", "acceptEdits", "--tools", "Read,Edit,Write,Glob,Grep");
      else args.push("--tools", "");
      const files = [];
      if (mcp) {
        const f = mcpConfigFile(mcp, "claude-mcp.json", { mcpServers: mcpServersJson(mcp) });
        files.push(f);
        // Built-in tools stay as above; only this server's tools are pre-approved.
        args.push("--mcp-config", f.path, "--allowedTools", `mcp__${mcp.name}`);
      }
      return { args, files, env: mcp ? { MCP_TOOL_TIMEOUT: "900000" } : {} }; // a look-up in the DMS may take minutes
    },
    parseTurn(stdout) {
      const j = lastJsonLine(stdout);
      if (!j) return { error: "Claude Code returned no result" };
      if (j.is_error) return { error: String(j.result || j.errors?.join("; ") || j.subtype || "Claude Code reported an error").slice(0, 400) };
      const u = j.usage || {};
      return {
        text: String(j.result ?? ""), model: Object.keys(j.modelUsage || {})[0] || null,
        usage: { input_tokens: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), output_tokens: u.output_tokens || 0, cache_read_tokens: u.cache_read_input_tokens || 0 },
        reported_cost_usd: typeof j.total_cost_usd === "number" ? j.total_cost_usd : null,
      };
    },
    testTurn: { prompt: OK_PROMPT },
  },

  // ── Codex ──────────────────────────────────────────────────────────────────
  codex: {
    bin: "codex",
    versionArgs: ["--version"],
    env(p) { return { ...homeEnv(p), CODEX_HOME: path.join(p.home, ".codex") }; },
    prepare(p) {
      // Keep the sign-in in this account's own file, never the OS keyring.
      writePrivateFile(path.join(p.home, ".codex", "config.toml"), 'cli_auth_credentials_store = "file"\n');
    },
    // Device sign-in: a page link and a code to type there; the CLI exits when approved.
    signIn: { args: ["login", "--device-auth", "-c", 'cli_auth_credentials_store="file"'], needsDeviceCode: true },
    afterSignIn(p) {
      if (!exists(path.join(p.home, ".codex", "auth.json"))) throw new Error("Codex finished without saving a sign-in");
    },
    async apply(p, method, value, run) {
      if (method === "auth_json") {
        const j = JSON.parse(value);
        if (!j || typeof j !== "object") throw new Error("auth.json must be a JSON object");
        writePrivateFile(path.join(p.home, ".codex", "auth.json"), JSON.stringify(j));
        return;
      }
      const r = await run(["login", "--with-api-key", "-c", 'cli_auth_credentials_store="file"'], { stdin: `${value}\n`, timeoutMs: 30_000 });
      if (r.code !== 0) throw new Error(`codex login refused the key: ${r.tail}`);
    },
    async status(p, method, run) {
      const r = await run(["login", "status", "-c", 'cli_auth_credentials_store="file"'], { timeoutMs: 20_000 });
      const text = `${r.stdout}\n${r.stderr}`;
      if (r.code === 0 && /logged in/i.test(text)) {
        const via = /chatgpt/i.test(text) ? "ChatGPT account" : /api key/i.test(text) ? "API key" : null;
        return { status: "signed_in", identity: via };
      }
      return { status: "needs_sign_in", detail: "Codex reports it is not signed in" };
    },
    logoutArgs: ["logout", "-c", 'cli_auth_credentials_store="file"'],
    turn({ prompt, system, model, mode, workspace, mcp }) {
      const args = ["exec", "--json", "--skip-git-repo-check", "--ephemeral", "-c", 'cli_auth_credentials_store="file"',
        "-s", mode === "workspace" ? "workspace-write" : "read-only", "-C", workspace];
      if (model) args.push("-m", model);
      if (mcp) {
        const k = `mcp_servers.${mcp.name}`;
        args.push("-c", `${k}.command=${tomlString(mcp.command)}`, "-c", `${k}.args=[${mcp.args.map(tomlString).join(",")}]`,
          "-c", `${k}.env=${tomlTable(mcp.env)}`, "-c", `${k}.startup_timeout_sec=30`, "-c", `${k}.tool_timeout_sec=900`,
          // Headless: nobody can answer a prompt, so Codex refuses anything that would
          // raise one. Its MCP tools ask by default, so pre-approve this one server's
          // tools: each call still goes through the bridge, where AI OS applies the
          // employee's permissions, approvals and guardrails. Shell and file access
          // keep the sandbox above; any other MCP server keeps Codex's default.
          "-c", 'approval_policy="never"', "-c", `${k}.default_tools_approval_mode="approve"`);
      }
      args.push(system ? `${system}\n\n---\n\n${prompt}` : prompt);
      return { args };
    },
    parseTurn(stdout) {
      let text = null; let usage = null; let error = null;
      for (const ev of jsonLines(stdout)) {
        if (ev.type === "item.completed" && ev.item?.type === "agent_message") text = ev.item.text;
        if (ev.type === "turn.completed" && ev.usage) usage = ev.usage;
        if (ev.type === "turn.failed" || ev.type === "error") error = ev.error?.message || ev.message || "Codex reported an error";
      }
      if (text == null) return { error: String(error || "Codex returned no answer").slice(0, 400) };
      return { text, usage: { input_tokens: usage?.input_tokens || 0, output_tokens: usage?.output_tokens || 0, cache_read_tokens: usage?.cached_input_tokens || 0 } };
    },
    testTurn: { prompt: OK_PROMPT },
  },

  // ── Gemini CLI ─────────────────────────────────────────────────────────────
  gemini: {
    bin: "gemini",
    versionArgs: ["--version"],
    env(p, method) {
      const e = homeEnv(p);
      const key = readSecretFile(p.dir, KEY_FILE);
      if (method === "api_key" && key) e.GEMINI_API_KEY = key;
      return e;
    },
    prepare(p, method) {
      const f = path.join(p.home, ".gemini", "settings.json");
      const s = readJson(f) || {};
      s.security = { ...(s.security || {}), auth: { ...(s.security?.auth || {}), selectedType: method === "api_key" ? "gemini-api-key" : "oauth-personal" } };
      writePrivateFile(f, JSON.stringify(s, null, 2));
    },
    // Google sign-in: a link, then the authorization code from Google's page pasted
    // back. The CLI stays open afterwards, so completion is the saved credential.
    signIn: { args: [], completeWhen: (p) => exists(path.join(p.home, ".gemini", "oauth_creds.json")) },
    afterSignIn(p) {
      if (!exists(path.join(p.home, ".gemini", "oauth_creds.json"))) throw new Error("Gemini CLI finished without saving a sign-in");
    },
    apply(p, method, value) { writeSecretFile(p.dir, KEY_FILE, value); },
    async status(p, method) {
      if (method === "api_key") return readSecretFile(p.dir, KEY_FILE) ? { status: "unconfirmed", detail: "Key in place; use Test to confirm it" } : { status: "needs_sign_in" };
      const creds = readJson(path.join(p.home, ".gemini", "oauth_creds.json"));
      if (!creds?.refresh_token && !creds?.access_token) return { status: "needs_sign_in", detail: "No Google sign-in on this host" };
      const acct = readJson(path.join(p.home, ".gemini", "google_accounts.json"));
      return { status: "signed_in", identity: acct?.active || null };
    },
    logoutArgs: null,
    turn({ prompt, system, model, mode, mcp }) {
      // Plan mode is read-only and would refuse the bridge's tools; with tools,
      // chat runs in default mode, where only trusted (bridge) tools run unasked.
      const approval = mode === "workspace" ? "auto_edit" : mcp ? "default" : "plan";
      const args = ["-p", system ? `${system}\n\n---\n\n${prompt}` : prompt, "-o", "json", "--approval-mode", approval];
      if (model) args.push("-m", model);
      const files = []; const env = {};
      if (mcp) {
        const servers = mcpServersJson(mcp);
        servers[mcp.name].trust = true;
        servers[mcp.name].timeout = 900_000;
        const f = mcpConfigFile(mcp, "gemini-settings.json", { mcpServers: servers });
        files.push(f);
        env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = f.path;
        args.push("--allowed-mcp-server-names", mcp.name);
      }
      return { args, files, env };
    },
    parseTurn(stdout) {
      const j = lastJsonLine(stdout) || (() => { try { return JSON.parse(stdout); } catch { return null; } })();
      if (!j) return { error: "Gemini CLI returned no result" };
      if (j.error) return { error: String(j.error.message || j.error).slice(0, 400) };
      let input = 0; let output = 0; let cached = 0; let model = null;
      for (const [m, s] of Object.entries(j.stats?.models || {})) {
        model = model || m;
        input += s.tokens?.prompt || 0; output += s.tokens?.candidates || 0; cached += s.tokens?.cached || 0;
      }
      return { text: String(j.response ?? ""), model, usage: { input_tokens: input, output_tokens: output, cache_read_tokens: cached } };
    },
    testTurn: { prompt: OK_PROMPT },
  },

  // ── Cursor ─────────────────────────────────────────────────────────────────
  cursor: {
    bin: "cursor-agent",
    versionArgs: ["--version"],
    env(p, method) {
      const e = { ...homeEnv(p), AGENT_CLI_CREDENTIAL_STORE: "file" };
      const key = readSecretFile(p.dir, KEY_FILE);
      if (method === "api_key" && key) e.CURSOR_API_KEY = key;
      return e;
    },
    // A link to Cursor's page; the CLI polls and exits when the person approves.
    signIn: { args: ["login"] },
    afterSignIn() {},
    apply(p, method, value) { writeSecretFile(p.dir, KEY_FILE, value); },
    async status(p, method, run) {
      const r = await run(["status"], { timeoutMs: 25_000 });
      // eslint-disable-next-line no-control-regex -- strip terminal colour codes
      const text = `${r.stdout}\n${r.stderr}`.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
      if (/not (logged|signed) in|unauthenticated|log in first/i.test(text)) return { status: "needs_sign_in", detail: "Cursor reports it is not signed in" };
      const m = text.match(/(?:logged in|signed in)(?: as)?\s*:?\s*([^\s]+@[^\s]+)/i);
      if (r.code === 0) return { status: "signed_in", identity: m?.[1] || null };
      return { status: "unconfirmed", detail: "Cursor could not confirm the sign-in; use Test" };
    },
    logoutArgs: ["logout"],
    // Its MCP client drops a call after 60 seconds (fixed in the CLI): slower tools answer with a ticket (toolBridge.js).
    toolCallLimitMs: 45_000,
    // `--resume <id>` goes on with the same chat: pictures and look-ups of the turn before are still known.
    canResume: true,
    turn({ prompt, system, model, mode, workspace, mcp, resume }) {
      const promptText = system && !resume ? `${system}\n\n---\n\n${prompt}` : prompt;
      // Unlike Claude Code, Cursor's -p/--print is a boolean flag; the prompt is the final positional argument.
      const files = [];
      const args = ["-p", "--output-format", mcp ? "stream-json" : "json", "--trust", "--workspace", workspace];
      // --mode knows only the two read-only modes, "plan" (writes a plan and stops) and "ask". Working is the default:
      // leave --mode out. Never use "plan" for a task: the CLI then plans the work instead of doing it.
      if (mcp || mode === "workspace") args.push("--force");
      else args.push("--mode", "ask");
      if (resume) args.push("--resume", resume);
      // Empty registry model broke Cursor after DBL-0356; MCP workflows need an explicit CLI model.
      args.push("--model", model || "composer-2.5");
      // --force runs everything that is not denied here. The employee works through the AI OS tools only: no shell, no
      // file changes (except in workspace mode), and no look at the host's own secrets.
      if (mcp || mode === "workspace") {
        const deny = ["Shell(*)", ...(mode === "workspace" ? [] : ["Write(**)", "Write(/**)"]),
          ...["/proc/**", "**/secrets/**", "**/host-key.json", "**/auth.json", "**/account.json"].map((f) => `Read(${f})`)];
        files.push({ path: path.join(workspace, ".cursor", "cli.json"), content: JSON.stringify({ permissions: { allow: mcp ? [`Mcp(${mcp.name}:*)`] : [], deny } }) });
      }
      if (mcp) {
        files.push({ path: path.join(workspace, ".cursor", "mcp.json"), content: JSON.stringify({ mcpServers: mcpServersJson(mcp) }), removeAfter: true });
        args.push("--approve-mcps");
      }
      args.push(promptText);
      return { args, files };
    },
    parseTurn(stdout, { mcpCalls = 0 } = {}) {
      const events = jsonLines(stdout);
      const session = events.find((j) => typeof j.session_id === "string" && j.session_id)?.session_id || null;
      let lastAssistant = "";
      for (const j of events) {
        if (j.type === "assistant" && j.message?.content?.length) {
          const t = j.message.content.find((c) => c.type === "text")?.text;
          if (t) lastAssistant = t;
        }
      }
      for (let i = events.length - 1; i >= 0; i--) {
        const j = events[i];
        if (j.type === "result") {
          if (j.is_error || j.subtype === "error") return { error: String(j.result || j.error || "Cursor reported an error").slice(0, 400) };
          const u = j.usage || {};
          const text = String(j.result ?? lastAssistant ?? "").trim();
          if (text || mcpCalls > 0) return { text: text || lastAssistant.trim(), usage: { input_tokens: u.inputTokens || u.input_tokens || 0, output_tokens: u.outputTokens || u.output_tokens || 0, cache_read_tokens: u.cacheReadTokens || 0 }, mcpCalls, session };
          return { error: "Cursor returned no result" };
        }
      }
      if (lastAssistant.trim()) return { text: lastAssistant.trim(), usage: {}, mcpCalls, session };
      const j = lastJsonLine(stdout);
      if (j?.type === "result" || j?.result !== undefined) {
        if (j.is_error || j.subtype === "error") return { error: String(j.result || j.error || "Cursor reported an error").slice(0, 400) };
        const u = j.usage || {};
        return { text: String(j.result ?? ""), usage: { input_tokens: u.inputTokens || u.input_tokens || 0, output_tokens: u.outputTokens || u.output_tokens || 0, cache_read_tokens: u.cacheReadTokens || 0 }, mcpCalls, session };
      }
      if (mcpCalls > 0) return { text: lastAssistant.trim(), usage: {}, mcpCalls, session };
      return { error: "Cursor returned no result" };
    },
    testTurn: { prompt: OK_PROMPT },
  },

  // ── GitHub Copilot CLI ─────────────────────────────────────────────────────
  copilot: {
    bin: "copilot",
    versionArgs: ["--version"],
    env(p, method) {
      const e = { ...homeEnv(p), COPILOT_HOME: path.join(p.home, ".copilot") };
      const token = readSecretFile(p.dir, TOKEN_FILE);
      if (method === "github_token" && token) e.COPILOT_GITHUB_TOKEN = token;
      return e;
    },
    prepare(p) {
      // No OS keychain on a server: keep the sign-in in this account's own file.
      const f = path.join(p.home, ".copilot", "settings.json");
      writePrivateFile(f, JSON.stringify({ ...(readJson(f) || {}), storeTokenPlaintext: true }, null, 2));
    },
    // GitHub device flow: a page link and a code to type there.
    signIn: { args: ["login", "--device-code"], needsDeviceCode: true },
    afterSignIn(p, result) {
      if (/token was not saved/i.test(result.output || "")) throw new Error("Copilot signed in but could not save the sign-in");
      if (!copilotUser(p)) throw new Error("Copilot finished without saving a sign-in");
    },
    apply(p, method, value) { writeSecretFile(p.dir, TOKEN_FILE, value); },
    async status(p, method) {
      if (method === "github_token") return readSecretFile(p.dir, TOKEN_FILE) ? { status: "unconfirmed", detail: "Token in place; use Test to confirm it" } : { status: "needs_sign_in" };
      const who = copilotUser(p);
      return who ? { status: "signed_in", identity: who } : { status: "needs_sign_in", detail: "No GitHub sign-in on this host" };
    },
    logoutArgs: ["logout"],
    turn({ prompt, system, model, mode, workspace, mcp }) {
      const args = ["-p", system ? `${system}\n\n---\n\n${prompt}` : prompt, "--output-format", "json", "--no-ask-user",
        "--no-custom-instructions", "--disable-builtin-mcps", "--no-auto-update", "--log-level", "none", "--add-dir", workspace];
      if (mode === "workspace") args.push("--allow-tool", "write");
      else if (mcp) args.push("--deny-tool", "shell", "--deny-tool", "write");
      else args.push("--available-tools");
      if (mcp) {
        const servers = mcpServersJson(mcp);
        servers[mcp.name] = { type: "local", ...servers[mcp.name], tools: ["*"], timeout: 900_000 };
        args.push("--additional-mcp-config", JSON.stringify({ mcpServers: servers }), "--allow-tool", mcp.name);
      }
      if (model) args.push("--model", model);
      return { args };
    },
    parseTurn(stdout) {
      let text = null; let error = null; let usage = null;
      for (const ev of jsonLines(stdout)) {
        const t = String(ev.type || "");
        if (/assistant\.message$/.test(t) && typeof ev.data?.content === "string" && ev.data.content.trim()) text = ev.data.content;
        if (/session\.error$/.test(t)) error = ev.data?.message || "Copilot reported an error";
        if (t === "result" && ev.exitCode && ev.exitCode !== 0 && !error) error = `Copilot exited with code ${ev.exitCode}`;
        if (/usage/.test(t) && ev.data) usage = ev.data;
      }
      if (text == null) return { error: String(error || "Copilot returned no answer").slice(0, 400) };
      return { text, usage: { input_tokens: usage?.inputTokens || 0, output_tokens: usage?.outputTokens || 0, cache_read_tokens: 0 } };
    },
    testTurn: { prompt: OK_PROMPT },
  },

  // ── OpenCode ───────────────────────────────────────────────────────────────
  opencode: {
    bin: "opencode",
    versionArgs: ["--version"],
    env(p) { return homeEnv(p); },
    // Signs OpenCode in with ChatGPT through OpenAI's device page.
    signIn: { args: ["auth", "login", "--provider", "openai", "--method", "ChatGPT Pro/Plus (headless)"], needsDeviceCode: true },
    afterSignIn(p) {
      const j = readJson(path.join(p.data, "opencode", "auth.json"));
      if (j?.openai?.type !== "oauth") throw new Error("OpenCode finished without saving a ChatGPT sign-in");
    },
    apply(p, method, value) {
      const f = path.join(p.data, "opencode", "auth.json");
      if (method === "auth_json") {
        const j = JSON.parse(value);
        if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("auth.json must be a JSON object");
        writePrivateFile(f, JSON.stringify(j));
      } else {
        writePrivateFile(f, JSON.stringify({ ...(readJson(f) || {}), opencode: { type: "api", key: value } }));
      }
    },
    async status(p) {
      const j = readJson(path.join(p.data, "opencode", "auth.json")) || {};
      const names = Object.keys(j);
      if (!names.length) return { status: "needs_sign_in", detail: "No OpenCode sign-in on this host" };
      return { status: "signed_in", identity: names.map((n) => (j[n]?.type === "oauth" ? `${n} (account)` : n)).join(", ") };
    },
    logoutArgs: null,
    turn({ prompt, system, model, mode, workspace, mcp }) {
      const args = ["run", "--format", "json", "--dir", workspace];
      if (mode !== "workspace") args.push("--agent", "plan");
      if (model) args.push("--model", model);
      args.push(system ? `${system}\n\n---\n\n${prompt}` : prompt);
      const env = {};
      if (mcp) {
        env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
          mcp: { [mcp.name]: { type: "local", command: [mcp.command, ...mcp.args], environment: mcp.env, enabled: true, timeout: 900_000 } },
          permission: { [`${mcp.name}_*`]: "allow" },
        });
      }
      return { args, env };
    },
    parseTurn(stdout) {
      const parts = []; let error = null; let usage = null;
      for (const ev of jsonLines(stdout)) {
        if (ev.type === "text" && typeof ev.part?.text === "string") parts.push(ev.part.text);
        if (ev.type === "error") error = ev.error?.data?.message || ev.error?.message || ev.message || "OpenCode reported an error";
        if (ev.part?.tokens) usage = ev.part.tokens;
      }
      if (!parts.length) return { error: String(error || "OpenCode returned no answer").slice(0, 400) };
      return { text: parts.join(""), usage: { input_tokens: usage?.input || 0, output_tokens: usage?.output || 0, cache_read_tokens: usage?.cache?.read || 0 } };
    },
    testTurn: { prompt: OK_PROMPT },
  },
};

/** The GitHub user Copilot saved a sign-in for in this account's home, if any. */
export function copilotUser(p) {
  const cfg = readJson(path.join(p.home, ".copilot", "config.json"));
  if (!cfg) return null;
  const last = cfg.lastLoggedInUser || cfg.last_logged_in_user;
  const key = last ? `${last.host || "https://github.com"}:${last.login}` : null;
  const tokens = cfg.authTokens || cfg.copilotTokens || {};
  if (key && tokens[key]) return last.login;
  const any = Object.keys(tokens)[0];
  return any ? any.split(":").pop() : null;
}
